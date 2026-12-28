import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fixture, waitFor } from './helpers.js';
import { Store } from '../server/store.js';
import { nextOccurrence } from '../server/jobs.js';
import { loadConfig } from '../server/config.js';
import { selectedDataDirectory } from '../scripts/setup.mjs';
import { createApp } from '../server/app.js';
import { fakeProviders } from './helpers.js';
import { spawnSync } from 'node:child_process';

test('API authentication, cookie login, logout, CORS, CSRF and login throttling', async t => {
  const f = await fixture(); t.after(f.close);
  assert.equal((await fetch(f.base + '/api/projects')).status, 401);
  assert.equal((await fetch(f.base + '/api/health')).status, 200);
  const preflight = await fetch(f.base + '/api/sessions', { method: 'OPTIONS', headers: { Origin: 'https://client.example', 'Access-Control-Request-Headers': 'X-API-Key' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  assert.equal(preflight.headers.get('access-control-allow-credentials'), null);
  let response = await fetch(f.base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'tester', password: f.config.password }) });
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  assert.match(response.headers.get('set-cookie'), /HttpOnly/);
  assert.match(response.headers.get('set-cookie'), /SameSite=Strict/i);
  assert.equal((await fetch(f.base + '/api/auth/me', { headers: { cookie } })).status, 200);
  response = await fetch(f.base + '/api/projects', { method: 'POST', headers: { cookie, Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: JSON.stringify({ path: f.projectDir }) });
  assert.equal(response.status, 403);
  assert.equal((await f.request('/projects', { path: f.projectDir }, 'POST', { Origin: 'https://client.example' })).status, 201);
  await fetch(f.base + '/api/auth/logout', { method: 'POST', headers: { cookie } });
  assert.equal((await fetch(f.base + '/api/auth/me', { headers: { cookie } })).status, 401);
  for (let i = 0; i < 11; i++) response = await fetch(f.base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'tester', password: 'wrong' }) });
  assert.equal(response.status, 429);
});

test('project canonicalization, directory pagination beyond 10,000, traversal and symlink boundaries', async t => {
  const f = await fixture(); t.after(f.close);
  await fs.writeFile(path.join(f.projectDir, 'example.txt'), 'hello');
  await fs.symlink('/etc', path.join(f.projectDir, 'outside'));
  const { data: project, status } = await f.request('/projects', { path: f.projectDir, name: 'Example' });
  assert.equal(status, 201);
  assert.equal((await f.request('/projects', { path: f.projectDir })).status, 409);
  assert.equal((await f.request(`/projects/${project.id}/file?path=example.txt`)).data.content, 'hello');
  assert.equal((await f.request(`/projects/${project.id}/file?path=../secret`)).status, 403);
  assert.equal((await f.request(`/projects/${project.id}/files?path=outside`)).status, 403);
  // Real filesystem integration: the old global tree cap must not return.
  for (let i = 0; i < 10100; i += 100) await Promise.all(Array.from({ length: 100 }, (_, j) => fs.writeFile(path.join(f.projectDir, `file-${String(i + j).padStart(5, '0')}`), '')));
  let cursor = '', total = 0;
  do {
    const result = await f.request(`/projects/${project.id}/files?limit=1000&cursor=${cursor}`);
    assert.equal(result.status, 200); total += result.data.entries.length; cursor = result.data.nextCursor;
  } while (cursor);
  assert.equal(total, 10102);
});

test('sessions persist turns, enforce single execution, handle structured input, usage, upload and resume', async t => {
  const f = await fixture(); t.after(f.close);
  const project = (await f.request('/projects', { path: f.projectDir })).data;
  const session = (await f.request('/sessions', { projectId: project.id, provider: 'claude', model: 'test-model', effort: 'high', permissionMode: 'bypass' })).data;
  assert.equal((await f.request(`/sessions/${session.id}/messages`, { text: 'question' })).status, 202);
  await waitFor(() => f.runtime.store.get('sessions', session.id).status === 'needs_input');
  const pending = (await f.request(`/sessions/${session.id}`)).data.pendingInput;
  assert.equal((await f.request(`/sessions/${session.id}/messages`, { text: 'overlap' })).status, 409);
  assert.equal((await f.request(`/sessions/${session.id}`, { model: 'other' }, 'PATCH')).status, 409);
  assert.equal((await f.request(`/sessions/${session.id}/input`, { requestId: pending.id, answers: {} })).status, 400);
  assert.equal((await f.request(`/sessions/${session.id}/input`, { requestId: pending.id, answers: { color: 'Blue' } })).status, 200);
  await waitFor(() => f.runtime.store.get('sessions', session.id).status === 'finished');
  assert.equal((await f.request(`/sessions/${session.id}/input`, { requestId: pending.id, answers: { color: 'Green' } })).status, 409);
  const saved = f.runtime.store.get('sessions', session.id);
  assert.equal(saved.usage.inputTokens, 17);
  const form = new FormData(); form.append('files', new Blob(['hello attachment']), 'note.txt');
  const response = await fetch(`${f.base}/api/sessions/${session.id}/attachments`, { method: 'POST', headers: { 'X-API-Key': f.config.apiKey }, body: form });
  assert.equal(response.status, 201);
  const [attachment] = await response.json(); assert.equal(attachment.path, undefined);
  assert.equal(await (await fetch(`${f.base}/api/attachments/${attachment.id}`, { headers: { 'X-API-Key': f.config.apiKey } })).text(), 'hello attachment');
  await f.request(`/sessions/${session.id}/messages`, { text: 'continue', attachmentIds: [attachment.id] });
  await waitFor(() => f.runtime.store.get('sessions', session.id).status === 'finished');
  const finished = (await f.request(`/sessions/${session.id}`)).data;
  assert.equal(finished.providerSessionId, saved.providerSessionId);
  assert.equal(finished.usage.inputTokens, 34);
  const events = (await f.request(`/sessions/${session.id}/events`)).data;
  assert(events.some(e => e.data.text?.includes('received 1 attachments')));
  const first = (await f.request(`/sessions/${session.id}/events?limit=3`)).data;
  const rest = (await f.request(`/sessions/${session.id}/events?after=${first.at(-1).id}`)).data;
  assert.equal(first.length + rest.length, events.length);
  const other = new Store(f.config.dataDir);
  assert.equal(other.get('sessions', session.id).providerSessionId, saved.providerSessionId);
  assert.equal(other.events(session.id).length, events.length); other.close();
});

test('stopping and recovery distinguish cancelled, failed and interrupted work', async t => {
  const f = await fixture(); t.after(f.close);
  const project = (await f.request('/projects', { path: f.projectDir })).data;
  const session = (await f.request('/sessions', { projectId: project.id, provider: 'codex', prompt: 'wait' })).data;
  assert.equal(session.status, 'running');
  const stopped = await f.request(`/sessions/${session.id}/stop`, {});
  assert.equal(stopped.data.status, 'cancelled');
  await f.request(`/sessions/${session.id}/messages`, { text: 'fail' });
  await waitFor(() => f.runtime.store.get('sessions', session.id).status === 'failed');
  await f.request(`/sessions/${session.id}/messages`, { text: 'wait' });
  await f.runtime.sessions.stop(session.id, 'interrupted');
  assert.equal(f.runtime.store.get('sessions', session.id).status, 'interrupted');
  f.runtime.store.patch('sessions', session.id, { status: 'running' });
  f.runtime.store.recover();
  assert.equal(f.runtime.store.get('sessions', session.id).status, 'interrupted');
  assert.equal(f.runtime.store.get('sessions', session.id).pendingInput, null);
});

test('program jobs execute with durable output, failure, cancellation, and overlap protection', async t => {
  const f = await fixture(); t.after(f.close);
  const project = (await f.request('/projects', { path: f.projectDir })).data;
  const input = { name: 'Program', projectId: project.id, kind: 'program', cron: '0 9 * * 1-5', timezone: 'America/Los_Angeles', enabled: false, command: [process.execPath, '-e', 'console.log("JOB_OK")'], timeoutSeconds: 5 };
  const job = (await f.request('/jobs', input)).data;
  const run = (await f.request(`/jobs/${job.id}/run`, {})).data;
  await waitFor(() => f.runtime.store.get('runs', run.id).status === 'finished');
  const result = (await f.request(`/runs/${run.id}`)).data;
  assert.match(result.output, /JOB_OK/); assert.equal(result.exitCode, 0);
  await f.request(`/jobs/${job.id}`, { command: ['/missing/orion-command'] }, 'PATCH');
  const failed = (await f.request(`/jobs/${job.id}/run`, {})).data;
  await waitFor(() => f.runtime.store.get('runs', failed.id).status === 'failed');
  await f.request(`/jobs/${job.id}`, { command: [process.execPath, '-e', 'setInterval(()=>{},1000)'] }, 'PATCH');
  const waiting = (await f.request(`/jobs/${job.id}/run`, {})).data;
  assert.equal((await f.request(`/jobs/${job.id}/run`, {})).status, 409);
  assert.equal((await f.request(`/jobs/${job.id}`, undefined, 'DELETE')).status, 409);
  await f.request(`/runs/${waiting.id}/stop`, {});
  assert.equal(f.runtime.store.get('runs', waiting.id).status, 'cancelled');
  assert.equal((await f.request(`/jobs/${job.id}/runs`)).data.length, 3);
});

test('agent jobs expose needs-input and keep transcript/results, scheduler advances exactly once', async t => {
  const f = await fixture(); t.after(f.close);
  const project = (await f.request('/projects', { path: f.projectDir })).data;
  const job = (await f.request('/jobs', { name: 'Agent', projectId: project.id, kind: 'agent', cron: '* * * * *', timezone: 'UTC', enabled: true, prompt: 'question', provider: 'codex', permissionMode: 'bypass', timeoutSeconds: 30 })).data;
  const due = new Date('2030-01-01T12:01:00.000Z');
  f.runtime.store.patch('jobs', job.id, { nextRunAt: due.toISOString() });
  f.runtime.jobs.tick(due); f.runtime.jobs.tick(due);
  const [run] = f.runtime.store.all('runs');
  assert.equal(f.runtime.store.all('runs').length, 1);
  await waitFor(() => f.runtime.store.get('runs', run.id).status === 'needs_input');
  const session = f.runtime.store.get('sessions', f.runtime.store.get('runs', run.id).sessionId);
  assert.equal((await f.request(`/sessions/${session.id}`, undefined, 'DELETE')).status, 409);
  await f.request(`/sessions/${session.id}/input`, { requestId: session.pendingInput.id, answers: { color: 'Green' } });
  await waitFor(() => f.runtime.store.get('runs', run.id).status === 'finished');
  const completed = f.runtime.store.get('runs', run.id);
  assert.match(completed.output, /Green/);
  assert.equal((await f.request(`/sessions/${session.id}`, undefined, 'DELETE')).status, 200);
  assert.deepEqual(f.runtime.store.get('runs', run.id), { ...completed, sessionId: null });
  assert.equal(f.runtime.store.get('jobs', job.id).nextRunAt, '2030-01-01T12:02:00.000Z');
});

test('cron timezone and input validation, settings and update gating', async t => {
  assert.equal(nextOccurrence('0 9 * * *', 'America/Los_Angeles', new Date('2026-12-01T00:00:00Z')), '2026-12-01T17:00:00.000Z');
  assert.throws(() => nextOccurrence('* * * * * *', 'UTC'));
  assert.throws(() => nextOccurrence('* * * * *', 'No/Zone'));
  const f = await fixture(); t.after(f.close);
  assert.equal((await f.request('/providers/claude/update', {})).status, 403);
  const preferences = (await f.request('/preferences', { theme: 'light', sound: true }, 'PATCH')).data;
  assert.equal(preferences.sound, true);
  assert.equal((await f.request('/preferences')).data.theme, 'light');
  assert.equal((await f.request('/preferences', { theme: 'wrong' }, 'PATCH')).status, 400);
  assert.equal((await f.request('/sessions', { projectId: 'not-id', provider: 'bogus' })).status, 400);
});

test('job partial edits preserve pause state, timezone and timeout', async t => {
  const f = await fixture(); t.after(f.close);
  const project = (await f.request('/projects', { path: f.projectDir })).data;
  const job = (await f.request('/jobs', { name: 'Paused', projectId: project.id, kind: 'program', command: ['true'], cron: '0 9 * * *', timezone: 'America/Los_Angeles', timeoutSeconds: 5, enabled: false })).data;
  const result = (await f.request(`/jobs/${job.id}`, { name: 'Renamed' }, 'PATCH')).data;
  assert.equal(result.enabled, false); assert.equal(result.timezone, 'America/Los_Angeles');
  assert.equal(result.timeoutSeconds, 5); assert.equal(result.nextRunAt, null);
});

test('isolated test data rejects symlink aliases and duplicate runtimes cannot recover live work', async t => {
  const f = await fixture(); t.after(f.close);
  const alias = path.join(f.root, 'alias'); await fs.symlink(f.config.dataDir, alias);
  const env = { ORION_TEST_MODE: 'true', ORION_DATA_DIR: f.config.dataDir, ORION_TEST_DATA_DIR: alias, ORION_PASSWORD: f.config.password, ORION_API_KEY: f.config.apiKey, ORION_COOKIE_SECRET: f.config.cookieSecret };
  assert.throws(() => loadConfig(env), /must differ/);
  assert.throws(() => selectedDataDirectory(env, true), /must be different/);
  const project = (await f.request('/projects', { path: f.projectDir })).data;
  const session = (await f.request('/sessions', { projectId: project.id, provider: 'claude', prompt: 'wait' })).data;
  await assert.rejects(createApp({ config: f.config, providers: fakeProviders(), scheduler: false }), /already in use/);
  assert.equal(f.runtime.store.get('sessions', session.id).status, 'running');
  await f.request(`/sessions/${session.id}/stop`, {});
});

test('file previews reject FIFOs without blocking', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(); t.after(f.close);
  assert.equal(spawnSync('mkfifo', [path.join(f.projectDir, 'pipe')]).status, 0);
  const project = (await f.request('/projects', { path: f.projectDir })).data;
  const response = await fetch(`${f.base}/api/projects/${project.id}/file?path=pipe`, { headers: { 'X-API-Key': f.config.apiKey }, signal: AbortSignal.timeout(1500) });
  assert.equal(response.status, 400);
});

test('deleting a session removes its database records but preserves files and other sessions', async t => {
  const f = await fixture(); t.after(f.close);
  const { store } = f.runtime;
  const project = (await f.request('/projects', { path: f.projectDir })).data;
  const create = async () => (await f.request('/sessions', { projectId: project.id, provider: 'claude' })).data;
  const target = await create();
  const neighbor = await create();
  const route = `/sessions/${target.id}`;
  const upload = async session => {
    const form = new FormData();
    form.append('files', new Blob(['original upload']), 'note.txt');
    const response = await fetch(`${f.base}/api/sessions/${session.id}/attachments`, {
      method: 'POST', headers: { 'X-API-Key': f.config.apiKey }, body: form,
    });
    assert.equal(response.status, 201);
    const [attachment] = await response.json();
    return store.get('attachments', attachment.id);
  };
  const file = await upload(target);
  const other = await upload(neighbor);
  await f.request(`${route}/messages`, { text: 'work', attachmentIds: [file.id] });
  await waitFor(() => store.get('sessions', target.id).status === 'finished');
  assert.ok(store.events(target.id).length);
  const code = path.join(f.projectDir, 'app.js');
  const artifact = path.join(f.projectDir, 'report.pdf');
  await fs.writeFile(code, 'const changed = true;');
  await fs.writeFile(artifact, 'generated report');

  assert.equal((await fetch(f.base + '/api' + route, { method: 'DELETE' })).status, 401);
  assert.equal((await f.request(route, undefined, 'DELETE')).status, 200);
  assert.equal((await f.request(route)).status, 404);
  assert.equal((await f.request(`${route}/messages`, { text: 'wait' })).status, 404);
  assert.deepEqual(store.events(target.id), []);
  assert.equal(store.get('attachments', file.id), null);
  assert.equal((await f.request(`/attachments/${file.id}`)).status, 404);
  assert.equal(await fs.readFile(file.path, 'utf8'), 'original upload');
  assert.equal(await fs.readFile(code, 'utf8'), 'const changed = true;');
  assert.equal(await fs.readFile(artifact, 'utf8'), 'generated report');
  assert.deepEqual(store.get('sessions', neighbor.id), neighbor);
  assert.deepEqual(store.get('attachments', other.id), other);
  assert.deepEqual(store.get('projects', project.id), project);
});

test('session deletion rolls back related changes without notifying clients if a write fails', async t => {
  const f = await fixture(); t.after(f.close);
  const { store } = f.runtime;
  const project = (await f.request('/projects', { path: f.projectDir })).data;
  const { id } = (await f.request('/sessions', { projectId: project.id, provider: 'claude' })).data;
  store.put('attachments', { id: 'file', sessionId: id });
  store.event(id, 'status', { status: 'finished' });
  store.db.exec(`CREATE TEMP TRIGGER block_delete BEFORE DELETE ON records WHEN OLD.kind = 'sessions'
    BEGIN SELECT RAISE(ABORT, 'simulated failure'); END`);
  const changes = [];
  store.on('change', event => changes.push(event));
  assert.throws(() => store.delete('sessions', id), /simulated failure/);
  assert.ok(store.get('sessions', id));
  assert.ok(store.get('attachments', 'file'));
  assert.equal(store.events(id).length, 1);
  assert.deepEqual(changes, []);
});

test('cancelling a program terminates TERM-ignoring descendants with closed stdio', { skip: process.platform !== 'linux' }, async t => {
  const f = await fixture(); t.after(f.close);
  const childScript = path.join(f.projectDir, 'child.cjs');
  const parentScript = path.join(f.projectDir, 'parent.cjs');
  const ready = path.join(f.projectDir, 'ready');
  await fs.writeFile(childScript, `process.on('SIGTERM',()=>{});require('fs').writeFileSync(${JSON.stringify(ready)},String(process.pid));setInterval(()=>{},1000);`);
  await fs.writeFile(parentScript, `require('child_process').spawn(process.execPath,[${JSON.stringify(childScript)}],{stdio:'ignore'});setInterval(()=>{},1000);`);
  const project = (await f.request('/projects', { path: f.projectDir })).data;
  const job = (await f.request('/jobs', { name: 'Descendants', projectId: project.id, kind: 'program', command: [process.execPath, parentScript], cron: '* * * * *', enabled: false, timeoutSeconds: 30 })).data;
  const run = (await f.request(`/jobs/${job.id}/run`, {})).data;
  await waitFor(async () => fs.stat(ready).then(() => true, () => false));
  const pid = Number(await fs.readFile(ready, 'utf8'));
  t.after(() => { try { process.kill(pid, 'SIGKILL'); } catch {} });
  await f.request(`/runs/${run.id}/stop`, {});
  await waitFor(async () => {
    try { return (await fs.readFile(`/proc/${pid}/stat`, 'utf8')).split(' ')[2] === 'Z'; } catch { return true; }
  });
  assert.equal(f.runtime.store.get('runs', run.id).status, 'cancelled');
});
