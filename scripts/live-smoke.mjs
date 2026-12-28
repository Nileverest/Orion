#!/usr/bin/env node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import dotenv from 'dotenv';

dotenv.config({ quiet: true });
const base = process.env.ORION_SMOKE_URL || `http://127.0.0.1:${process.env.ORION_TEST_PORT || 3101}`;
const headers = { 'X-API-Key': process.env.ORION_API_KEY };
if (!headers['X-API-Key']) throw new Error('Set ORION_API_KEY or run npm run setup first.');
const health = await (await fetch(base + '/api/health')).json();
if (!health.testMode && process.env.ORION_ALLOW_LIVE_PROD_TEST !== 'true') throw new Error('Live smoke defaults to an isolated test instance. Set ORION_ALLOW_LIVE_PROD_TEST=true explicitly to test production.');
async function api(route, body, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(base + '/api' + route, { method, headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const result = await response.json();
  if (!response.ok) throw new Error(`${method} ${route}: ${result.error || response.status}`);
  return result;
}
async function finish(id, timeout = 180000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const session = await api(`/sessions/${id}`);
    if (session.status === 'finished') return session;
    if (session.status === 'needs_input') throw new Error('Unexpected input request in no-tools smoke test');
    if (!['running', 'idle'].includes(session.status)) throw new Error(`${session.provider}: ${session.status}: ${session.error}`);
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error('Live provider turn timed out');
}
const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'orion-live-'));
let project;
const sessions = [];
try {
  project = await api('/projects', { name: 'Orion live verification', path: folder });
  const providers = await api('/providers');
  for (const name of ['claude', 'codex']) {
    const provider = providers.find(p => p.id === name);
    if (!provider?.installed || !provider.models?.length) throw new Error(`${name} is unavailable or model discovery failed: ${provider?.error || ''}`);
    const model = provider.models.find(m => m.isDefault) || provider.models[0];
    const marker = `ORION_${name.toUpperCase()}_${randomBytes(5).toString('hex')}`;
    const session = await api('/sessions', { projectId: project.id, provider: name, model: model.id, effort: model.efforts.includes('low') ? 'low' : model.defaultEffort || '', permissionMode: 'bypass', title: `${name} live smoke`, prompt: `Do not use tools. Remember this exact verification token: ${marker}. Reply with only that token.` });
    sessions.push(session.id);
    const completed = await finish(session.id);
    if (!completed.providerSessionId) throw new Error(`${name} did not retain a provider session ID`);
    let events = await api(`/sessions/${session.id}/events?limit=1000`);
    const initial = events.filter(e => e.type === 'message' && e.data.role === 'assistant').at(-1)?.data.text;
    if (!initial?.includes(marker)) throw new Error(`${name} did not return expected token`);
    const lastId = events.at(-1).id;
    await api(`/sessions/${session.id}/messages`, { text: 'Do not use tools. What exact verification token did I ask you to remember? Reply with only that token.' });
    const resumed = await finish(session.id);
    events = await api(`/sessions/${session.id}/events?after=${lastId}&limit=1000`);
    const answer = events.filter(e => e.type === 'message' && e.data.role === 'assistant').at(-1)?.data.text;
    if (!answer?.includes(marker) || resumed.providerSessionId !== completed.providerSessionId) throw new Error(`${name} resume continuity failed`);
    console.log(`PASS ${name}: discovered ${provider.models.length} models; API turn and separate-process resume; ${resumed.usage.inputTokens + resumed.usage.outputTokens} recorded tokens; quota ${provider.quota?.supported ? 'available' : 'unsupported'}.`);
  }
  console.log('PASS live Orion API verification. Temporary sessions/project cleaned up.');
} finally {
  for (const id of sessions) {
    try { await api(`/sessions/${id}/stop`, {}); await api(`/sessions/${id}`, undefined, 'DELETE'); } catch (error) { console.error('Cleanup:', error.message); }
  }
  if (project) try { await api(`/projects/${project.id}`, undefined, 'DELETE'); } catch (error) { console.error('Cleanup:', error.message); }
  await fs.rm(folder, { recursive: true, force: true });
}
