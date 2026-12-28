#!/usr/bin/env node
// Explicit host acceptance: restarts only the Orion test service and waits for a real cron tick.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import dotenv from 'dotenv';
dotenv.config({ quiet: true });
const base = `http://127.0.0.1:${process.env.ORION_TEST_PORT || 3101}`;
const headers = { 'X-API-Key': process.env.ORION_API_KEY };
async function api(route, body, method = body === undefined ? 'GET' : 'POST') {
  const res = await fetch(base + '/api' + route, { method, headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const value = await res.json(); if (!res.ok) throw new Error(value.error); return value;
}
async function until(check, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 250)); }
  throw new Error('Host check timed out');
}
const health = await until(() => api('/health').catch(() => null));
if (!health.testMode) throw new Error('Host acceptance requires an Orion test instance');
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orion-host-'));
let project, session, job;
try {
  project = await api('/projects', { name: 'Host acceptance', path: root });
  session = await api('/sessions', { projectId: project.id, provider: 'claude', title: 'Restart persistence' });
  const form = new FormData(); form.append('files', new Blob(['PERSISTED_AFTER_RESTART']), 'proof.txt');
  const upload = await fetch(`${base}/api/sessions/${session.id}/attachments`, { method: 'POST', headers, body: form });
  if (!upload.ok) throw new Error('Host upload failed');
  const [attachment] = await upload.json();
  job = await api('/jobs', { name: 'Real scheduler tick', projectId: project.id, kind: 'program', cron: '* * * * *', timezone: 'UTC', enabled: true, command: [process.execPath, '-e', 'console.log("ORION_SCHEDULED_OK")'], timeoutSeconds: 5 });
  await promisify(execFile)('systemctl', ['--user', 'restart', 'orion-test.service']);
  await until(() => api('/health').then(value => value.testMode, () => false));
  if ((await api(`/sessions/${session.id}`)).title !== 'Restart persistence') throw new Error('Session metadata lost on restart');
  const text = await (await fetch(`${base}/api/attachments/${attachment.id}`, { headers })).text();
  if (text !== 'PERSISTED_AFTER_RESTART') throw new Error('Uploaded attachment lost on restart');
  console.log('PASS systemd restart: project, session and attachment persist; test port remains isolated.');
  console.log('Waiting for the next real minute-based cron occurrence…');
  const run = await until(async () => (await api(`/jobs/${job.id}/runs`)).find(r => r.status === 'finished'), 75000);
  if (!run.output.includes('ORION_SCHEDULED_OK') || run.exitCode !== 0) throw new Error('Scheduled program did not complete successfully');
  console.log('PASS real scheduler: persisted recurring job launched automatically and recorded output/exit code.');
} finally {
  if (job) {
    for (const run of await api(`/jobs/${job.id}/runs`)) if (['running', 'needs_input'].includes(run.status)) await api(`/runs/${run.id}/stop`, {});
    await api(`/jobs/${job.id}`, undefined, 'DELETE');
  }
  if (session) await api(`/sessions/${session.id}`, undefined, 'DELETE');
  if (project) await api(`/projects/${project.id}`, undefined, 'DELETE');
  await fs.rm(root, { recursive: true, force: true });
}
