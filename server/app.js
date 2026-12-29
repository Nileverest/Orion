import express from 'express';
import multer from 'multer';
import { z } from 'zod';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Store, now } from './store.js';
import { createAuth } from './auth.js';
import { fail, projectPath, listFiles, previewFile } from './files.js';
import { SessionManager, busyStatuses } from './sessions.js';
import { JobManager } from './jobs.js';
import { openapi } from './openapi.js';
import { acquireDataLock } from './lock.js';

const id = z.string().uuid();
const short = z.string().max(250);
const mode = z.enum(['default', 'bypass']);
const selection = { model: short.optional(), effort: z.string().max(40).optional(), permissionMode: mode.optional() };
const sessionInput = z.object({ projectId: id, title: z.string().trim().max(160).optional(), provider: short.min(1), ...selection, prompt: z.string().max(200000).optional(), attachmentIds: z.array(id).max(10).optional() }).strict();
const messageInput = z.object({ text: z.string().max(200000), attachmentIds: z.array(id).max(10).default([]) }).strict().refine(v => v.text.trim() || v.attachmentIds.length, 'Message or attachments required');
const queuedEdit = messageInput.safeExtend({ revision: z.number().int().positive() });
const jobInput = z.object({ name: z.string().trim().min(1).max(160), projectId: id, kind: z.enum(['program', 'agent']), cron: z.string().min(1).max(120), timezone: z.string().min(1).max(80).default('UTC'), enabled: z.boolean().default(true), command: z.array(z.string().max(32000)).max(100).optional(), prompt: z.string().max(200000).optional(), provider: short.optional(), ...selection, timeoutSeconds: z.number().int().min(5).max(604800).default(3600) }).strict();
const jobPatchInput = jobInput.partial().extend({ timezone: z.string().min(1).max(80).optional(), enabled: z.boolean().optional(), timeoutSeconds: z.number().int().min(5).max(604800).optional() });
const parse = (schema, value) => {
  const result = schema.safeParse(value);
  if (!result.success) fail(400, result.error.issues.map(i => `${i.path.join('.') || 'request'}: ${i.message}`).join('; '));
  return result.data;
};
const bounded = (value, fallback, max) => {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < 0 || n > max) fail(400, 'Invalid pagination parameter');
  return n;
};

export async function createApp(options) {
  const release = acquireDataLock(options.config.dataDir);
  try {
    const runtime = await createAppInternal(options);
    const close = runtime.close;
    runtime.close = async () => { try { await close(); } finally { release(); } };
    return runtime;
  } catch (error) { release(); throw error; }
}

async function createAppInternal({ config, providers, store: suppliedStore, scheduler = true }) {
  const store = suppliedStore || new Store(config.dataDir);
  store.recover();
  const sessions = new SessionManager(store, providers);
  const uploading = new Map();
  const jobs = new JobManager(store, sessions);
  const app = express();
  app.disable('x-powered-by');
  const auth = createAuth(config, store);
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'same-origin');
    res.set('X-Frame-Options', 'DENY');
    res.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    next();
  });
  app.use('/api', auth.cors);
  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.use(express.json({ limit: '1mb' }));
  app.get('/api/health', (_req, res) => res.json({ ok: true, name: 'Orion', version: '0.1.0', testMode: config.testMode }));
  app.post('/api/auth/login', auth.login);
  app.use('/api', auth.authenticate, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.get('/api/auth/me', (req, res) => res.json({ username: req.auth.username }));
  app.post('/api/auth/logout', auth.logout);
  app.get('/api/openapi.json', (_req, res) => res.json(openapi));

  let providerCache = [];
  let providerCheckedAt = 0;
  let providerPending;
  async function getProviders(refresh = false) {
    if (!refresh && providerCache.length && Date.now() - providerCheckedAt < 5 * 60 * 1000) return providerCache;
    if (providerPending) return providerPending;
    providerPending = Promise.all([...providers.values()].map(async provider => {
      try { return await provider.inspect({ refresh }); }
      catch (error) { return { id: provider.id, name: provider.name, installed: false, models: [], quota: { supported: false, message: 'Provider unavailable' }, error: error.message }; }
    })).then(result => {
      providerCache = result; providerCheckedAt = Date.now();
      store.emit('change', { entity: 'provider' });
      return result;
    }).finally(() => { providerPending = null; });
    return providerPending;
  }
  const providerTimer = setInterval(() => { getProviders(true).catch(() => {}); }, 30 * 60 * 1000);
  providerTimer.unref();
  app.get('/api/providers', async (_req, res) => res.json(await getProviders()));
  app.post('/api/providers/refresh', async (_req, res) => res.json(await getProviders(true)));
  app.get('/api/providers/:id/models', async (req, res) => {
    const provider = (await getProviders()).find(p => p.id === req.params.id);
    if (!provider) fail(404, 'Provider not found');
    res.json(provider.models);
  });
  app.post('/api/providers/:id/update', async (req, res) => {
    const provider = providers.get(req.params.id);
    if (!provider) fail(404, 'Provider not found');
    if (!config.allowProviderUpdates) fail(403, 'Provider updates are disabled. Set ORION_ALLOW_PROVIDER_UPDATES=true in .env to enable.');
    if (sessions.updating.has(provider.id) || store.all('sessions').some(s => s.provider === provider.id && busyStatuses.includes(s.status))) fail(409, 'Provider has an active session or update');
    sessions.updating.add(provider.id);
    try { const result = await provider.update(); await getProviders(true); res.json(result || { ok: true }); }
    finally { sessions.updating.delete(provider.id); }
  });
  app.get('/api/dashboard', async (_req, res) => {
    const all = store.all('sessions');
    const counts = Object.fromEntries(['running', 'needs_input', 'finished', 'failed', 'idle', 'interrupted', 'cancelled'].map(status => [status, all.filter(s => s.status === status).length]));
    res.json({ counts, sessions: all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 30), providers: await getProviders(), jobs: store.all('jobs'), recentRuns: store.all('runs').slice(0, 20) });
  });

  app.get('/api/projects', (_req, res) => res.json(store.all('projects')));
  app.post('/api/projects', async (req, res) => {
    const input = parse(z.object({ name: z.string().trim().min(1).max(160).optional(), path: z.string().min(1).max(4096) }).strict(), req.body);
    const canonical = await projectPath(input.path);
    if (store.all('projects').some(p => p.path === canonical)) fail(409, 'This folder is already a project');
    res.status(201).json(store.put('projects', { id: randomUUID(), name: input.name || path.basename(canonical) || canonical, path: canonical, createdAt: now() }));
  });
  const get = (kind, recordId) => { const item = store.get(kind, recordId); if (!item) fail(404, `${kind.slice(0, -1)} not found`); return item; };
  app.delete('/api/projects/:id', (req, res) => {
    get('projects', req.params.id);
    if (store.all('sessions').some(s => s.projectId === req.params.id) || store.all('jobs').some(j => j.projectId === req.params.id)) fail(409, 'Delete this project’s sessions and jobs before removing the project');
    store.delete('projects', req.params.id); res.json({ ok: true });
  });
  app.get('/api/projects/:id/files', async (req, res) => res.json(await listFiles(get('projects', req.params.id), req.query.path || '', req.query.cursor || '', Math.max(1, bounded(req.query.limit, 200, 1000)))));
  app.get('/api/projects/:id/file', async (req, res) => res.json(await previewFile(get('projects', req.params.id), req.query.path || '')));

  app.get('/api/sessions', (req, res) => res.json(store.all('sessions').filter(s => !req.query.projectId || s.projectId === req.query.projectId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))));
  app.post('/api/sessions', (req, res) => {
    const input = parse(sessionInput, req.body);
    if (input.attachmentIds?.length) fail(400, 'Create session, upload attachments, then send a message');
    const session = sessions.create(input);
    if (input.prompt?.trim()) sessions.start(session.id, input.prompt);
    res.status(201).json(store.get('sessions', session.id));
  });
  app.get('/api/sessions/:id', (req, res) => res.json(sessions.detail(req.params.id)));
  app.patch('/api/sessions/:id', (req, res) => {
    get('sessions', req.params.id);
    const input = parse(z.object({ title: z.string().trim().min(1).max(160).optional(), ...selection }).strict(), req.body);
    if (sessions.active.has(req.params.id) && Object.keys(input).some(k => k !== 'title')) fail(409, 'Stop the session before changing model, effort, or permissions');
    store.patch('sessions', req.params.id, input);
    res.json(sessions.detail(req.params.id));
  });
  app.delete('/api/sessions/:id', (req, res) => {
    const session = get('sessions', req.params.id);
    if (uploading.has(session.id)) fail(409, 'Session has a file operation in progress');
    if (sessions.active.has(session.id) || busyStatuses.includes(session.status)) fail(409, 'Stop the session before deleting it');
    if (store.all('runs').some(r => r.sessionId === session.id && busyStatuses.includes(r.status))) fail(409, 'Stop the job run before deleting its session');
    // Keep the checks and database deletion synchronous so a turn or upload cannot start in between.
    store.delete('sessions', session.id);
    res.json({ ok: true });
  });
  app.get('/api/sessions/:id/events', (req, res) => {
    get('sessions', req.params.id);
    res.json(store.events(req.params.id, bounded(req.query.after, 0, Number.MAX_SAFE_INTEGER), Math.max(1, bounded(req.query.limit, 500, 1000))));
  });
  app.post('/api/sessions/:id/messages', (req, res) => {
    const input = parse(messageInput, req.body);
    sessions.start(req.params.id, input.text, input.attachmentIds);
    res.status(202).json({ accepted: true });
  });
  app.post('/api/sessions/:id/queue', (req, res) => {
    res.status(201).json(sessions.enqueue(req.params.id, parse(messageInput, req.body)));
  });
  app.patch('/api/sessions/:id/queue/:messageId', (req, res) => {
    res.json(sessions.editQueued(req.params.id, req.params.messageId, parse(queuedEdit, req.body)));
  });
  app.delete('/api/sessions/:id/queue/:messageId', (req, res) => {
    sessions.deleteQueued(req.params.id, req.params.messageId);
    res.json({ ok: true });
  });
  app.post('/api/sessions/:id/queue/:messageId/resume', (req, res) => {
    sessions.resumeQueue(req.params.id, req.params.messageId);
    res.status(202).json({ accepted: true });
  });
  app.post('/api/sessions/:id/input', (req, res) => {
    get('sessions', req.params.id);
    const input = parse(z.object({ requestId: z.string().min(1).max(300), answers: z.record(z.string(), z.union([z.string().max(50000), z.array(z.string().max(50000)).max(100)])).optional(), decision: z.enum(['allow', 'deny']).optional(), text: z.string().max(100000).optional() }).strict(), req.body);
    sessions.answer(req.params.id, input); res.json({ accepted: true });
  });
  app.post('/api/sessions/:id/stop', async (req, res) => { get('sessions', req.params.id); res.json(await sessions.stop(req.params.id)); });

  const uploadsDir = path.join(config.dataDir, 'uploads');
  await fs.mkdir(uploadsDir, { recursive: true, mode: 0o700 });
  const upload = multer({ storage: multer.diskStorage({ destination: uploadsDir, filename: (_req, file, cb) => cb(null, `${randomUUID()}${path.extname(file.originalname).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 15)}`) }), limits: { fileSize: config.maxUploadBytes, files: 10, fields: 0, parts: 10 } });
  app.post('/api/sessions/:id/attachments', async (req, res) => {
    get('sessions', req.params.id);
    uploading.set(req.params.id, (uploading.get(req.params.id) || 0) + 1);
    const attachments = [];
    let committed = false;
    try {
      await new Promise((resolve, reject) => upload.array('files', 10)(req, res, error => error ? reject(error) : resolve()));
      if (!req.files?.length) fail(400, 'Attach one or more files in the files field');
      for (const file of req.files) await fs.chmod(file.path, 0o600);
      if (req.aborted || res.destroyed) return;
      get('sessions', req.params.id);
      // No await between ownership validation and committing attachment metadata.
      for (const file of req.files) attachments.push(store.put('attachments', { id: randomUUID(), sessionId: req.params.id, name: path.basename(file.originalname).replace(/[\r\n]/g, ''), mime: file.mimetype, size: file.size, path: file.path, createdAt: now() }));
      committed = true;
      res.status(201).json(attachments.map(({ path, ...file }) => file));
    } finally {
      // Hold the ownership guard through actual upload/cleanup, even when the
      // browser disconnects before chmod or multipart processing finishes.
      if (!committed) {
        for (const file of req.files || []) await fs.rm(file.path, { force: true });
        for (const attachment of attachments) store.delete('attachments', attachment.id);
      }
      const count = uploading.get(req.params.id) || 1;
      if (count <= 1) uploading.delete(req.params.id); else uploading.set(req.params.id, count - 1);
    }
  });
  app.get('/api/attachments/:id', (req, res) => {
    const attachment = get('attachments', req.params.id);
    res.set('Content-Type', 'application/octet-stream');
    // The private data directory normally lives beneath ~/.local. Paths come
    // only from authenticated attachment records, not user URL path input.
    res.download(attachment.path, attachment.name, { dotfiles: 'allow' });
  });

  app.get('/api/jobs', (_req, res) => res.json(store.all('jobs')));
  app.post('/api/jobs', (req, res) => res.status(201).json(jobs.create(parse(jobInput, req.body))));
  app.patch('/api/jobs/:id', (req, res) => res.json(jobs.update(req.params.id, parse(jobPatchInput, req.body))));
  app.delete('/api/jobs/:id', (req, res) => {
    get('jobs', req.params.id);
    if ([...jobs.active.values()].some(r => r.jobId === req.params.id)) fail(409, 'Stop this job’s active run before deleting it');
    store.delete('jobs', req.params.id); res.json({ ok: true });
  });
  app.post('/api/jobs/:id/run', (req, res) => res.status(202).json(jobs.launch(req.params.id)));
  app.get('/api/jobs/:id/runs', (req, res) => { get('jobs', req.params.id); res.json(store.all('runs').filter(r => r.jobId === req.params.id).slice(0, 200)); });
  app.get('/api/runs/:id', (req, res) => res.json(get('runs', req.params.id)));
  app.post('/api/runs/:id/stop', async (req, res) => { get('runs', req.params.id); res.json(await jobs.stop(req.params.id)); });

  app.get('/api/preferences', (_req, res) => res.json(store.get('preferences', 'user') || { theme: 'dark', sound: false }));
  app.patch('/api/preferences', (req, res) => {
    const input = parse(z.object({ theme: z.enum(['dark', 'light', 'system']).optional(), sound: z.boolean().optional() }).strict(), req.body);
    res.json(store.put('preferences', { id: 'user', theme: 'dark', sound: false, ...store.get('preferences', 'user'), ...input }));
  });

  const clients = new Set();
  app.get('/api/events', (req, res) => {
    if (clients.size >= 100) fail(503, 'Too many live connections');
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    res.write('retry: 2000\nevent: change\ndata: {"entity":"sync"}\n\n');
    clients.add(res);
    const listener = event => {
      if (res.writableLength > 1024 * 1024) return res.end();
      res.write(`event: change\ndata: ${JSON.stringify(event)}\n\n`);
    };
    store.on('change', listener);
    const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 20000);
    // Reconnect periodically to revalidate cookie expiry/rotations.
    const expires = setTimeout(() => res.end(), 60 * 60 * 1000);
    res.on('close', () => { clearInterval(heartbeat); clearTimeout(expires); store.off('change', listener); clients.delete(res); });
  });
  app.use('/api', (_req, res) => res.status(404).json({ error: 'API endpoint not found' }));
  app.use(express.static(config.staticDir, { index: false, maxAge: '1h' }));
  app.get('/{*path}', (_req, res, next) => res.sendFile(path.join(config.staticDir, 'index.html'), error => error && next(error)));
  app.use((error, _req, res, _next) => {
    if (res.headersSent) return res.end();
    const status = error instanceof multer.MulterError ? 400 : error.status || 500;
    if (status >= 500) console.error('[Orion]', error.message);
    res.status(status).json({ error: error.code === 'LIMIT_FILE_SIZE' ? `File exceeds ${config.maxUploadBytes / 1024 / 1024} MiB limit` : status >= 500 ? 'Internal server error. Check the Orion service log.' : error.message });
  });
  if (scheduler) jobs.startScheduler();
  const close = async () => {
    sessions.closing = true;
    clearInterval(providerTimer);
    for (const client of clients) client.end();
    await jobs.close(); await sessions.close();
    if (providerPending) await providerPending.catch(() => {});
    if (!suppliedStore) store.close();
  };
  return { app, store, sessions, jobs, close, getProviders };
}
