import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createApp } from '../server/app.js';

export function fakeProviders() {
  return new Map(['claude', 'codex'].map(id => [id, {
    id, name: id === 'claude' ? 'Claude Code' : 'Codex',
    async inspect() { return { id, name: this.name, installed: true, version: '1.0.0', latestVersion: '1.1.0', updateAvailable: true, models: [{ id: 'test-model', name: 'Test Model', efforts: ['low', 'high'], defaultEffort: 'low', isDefault: true }], quota: { supported: true, windows: [{ name: '5 hours', usedPercent: 23 }] } }; },
    async run(ctx) {
      ctx.setProviderSessionId(ctx.session.providerSessionId || `test-${ctx.session.id}`);
      if (id === 'codex') ctx.emit('provider', { name: 'thread/status/changed', status: { type: 'active', activeFlags: [] } });
      ctx.emit('activity', { name: 'Background worker', status: 'running', text: 'Inspecting the project' });
      if (ctx.prompt.includes('fail')) throw new Error('Simulated provider failure');
      if (ctx.prompt.includes('wait')) await new Promise((resolve, reject) => {
        if (ctx.signal.aborted) return reject(new Error('Aborted'));
        ctx.signal.addEventListener('abort', () => reject(new Error('Aborted')), { once: true });
      });
      if (ctx.prompt.includes('search')) {
        ctx.emit('message', { role: 'assistant', text: 'I’ll check the documentation.' });
        ctx.emit('tool', { name: 'webSearch', status: 'completed', input: { query: 'Orion guide' }, output: 'Guide found' });
        ctx.emit('provider', { name: 'search-complete' });
      }
      let answer;
      if (ctx.prompt.includes('question')) answer = await ctx.requestInput({ kind: 'question', title: 'Choose a color', questions: [{ id: 'color', question: 'Which color?', options: [{ label: 'Blue' }, { label: 'Green' }], multiSelect: false }] });
      if (ctx.prompt.includes('permission')) answer = await ctx.requestInput({ kind: 'permission', title: 'Allow command?', toolName: 'Bash', input: { command: 'pwd' } });
      ctx.emit('tool', { name: 'Read', status: 'completed', output: 'File contents' });
      ctx.emit('message', { role: 'assistant', text: `Reply: ${ctx.prompt}${answer ? ' ' + JSON.stringify(answer) : ''}${ctx.attachments.length ? `; received ${ctx.attachments.length} attachments` : ''}` });
      ctx.emit('usage', { inputTokens: 17, outputTokens: 9, costUsd: 0.01 });
    },
    async update() { return { ok: true }; },
    async close() {},
  }]));
}

export async function fixture(options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orion-test-'));
  const projectDir = path.join(root, 'project');
  await fs.mkdir(projectDir);
  const config = {
    dataDir: path.join(root, '.private', 'data'), staticDir: path.resolve('dist'), username: 'tester', password: 'test-password-only', apiKey: 'test-api-key-that-is-long-enough-1234', cookieSecret: 'test-cookie-secret-that-is-long-enough',
    corsOrigins: ['*'], secureCookie: false, maxUploadBytes: 1024 * 1024, allowProviderUpdates: false, testMode: true,
    ...options.config,
  };
  const runtime = await createApp({ config, providers: options.providers || fakeProviders(), scheduler: false });
  const server = runtime.app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  async function request(route, body, method = body === undefined ? 'GET' : 'POST', extra = {}) {
    const response = await fetch(base + '/api' + route, { method, headers: { 'x-api-key': config.apiKey, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, data: await response.json(), response };
  }
  async function close() {
    await runtime.close();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  }
  return { root, projectDir, config, runtime, server, base, request, close };
}

export async function waitFor(predicate, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await predicate();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('Timed out waiting for condition');
}
