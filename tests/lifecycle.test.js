import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fixture, waitFor } from './helpers.js';
import { CodexRpc } from '../server/providers/rpc.js';

test('aborted upload retains ownership until cleanup, preventing orphan attachments', async t => {
  const f = await fixture(); t.after(f.close);
  const project = (await f.request('/projects', { path: f.projectDir })).data;
  const session = (await f.request('/sessions', { projectId: project.id, provider: 'claude' })).data;
  const original = fs.chmod;
  let unblock, entered = false;
  const pause = new Promise(resolve => { unblock = resolve; });
  fs.chmod = async (...args) => { if (args[0].includes('/uploads/')) { entered = true; await pause; } return original(...args); };
  const controller = new AbortController();
  try {
    const form = new FormData(); form.append('files', new Blob(['abort me']), 'aborted.txt');
    const upload = fetch(`${f.base}/api/sessions/${session.id}/attachments`, { method: 'POST', headers: { 'X-API-Key': f.config.apiKey }, body: form, signal: controller.signal }).catch(error => error);
    await waitFor(() => entered);
    controller.abort(); await upload;
    assert.equal((await f.request(`/sessions/${session.id}`, undefined, 'DELETE')).status, 409);
    unblock();
    await waitFor(async () => (await fs.readdir(path.join(f.config.dataDir, 'uploads'))).length === 0);
    await waitFor(async () => (await f.request(`/sessions/${session.id}`, undefined, 'DELETE')).status === 200);
    assert.equal(f.runtime.store.all('attachments').length, 0);
  } finally { unblock(); fs.chmod = original; }
});

test('file preview checks the opened descriptor after an intermediate directory is replaced', { skip: process.platform !== 'linux' }, async t => {
  const f = await fixture(); t.after(f.close);
  const nested = path.join(f.projectDir, 'nested'), outside = path.join(f.root, 'outside');
  await fs.mkdir(nested); await fs.mkdir(outside);
  await fs.writeFile(path.join(nested, 'value.txt'), 'inside');
  await fs.writeFile(path.join(outside, 'value.txt'), 'outside sentinel');
  const project = (await f.request('/projects', { path: f.projectDir })).data;
  const original = fs.open;
  let swapped = false;
  fs.open = async (...args) => {
    if (args[0] === path.join(nested, 'value.txt') && !swapped) {
      swapped = true; await fs.rename(nested, path.join(f.projectDir, 'original')); await fs.symlink(outside, nested);
    }
    return original(...args);
  };
  try {
    const result = await f.request(`/projects/${project.id}/file?path=nested/value.txt`);
    assert.equal(result.status, 403);
    assert(!JSON.stringify(result.data).includes('outside sentinel'));
  } finally { fs.open = original; }
});

test('Codex RPC closing kills remaining group descendants and shares its completion promise', { skip: process.platform !== 'linux' }, async t => {
  const f = await fixture(); t.after(f.close);
  const childScript = path.join(f.root, 'descendant.cjs'), parentScript = path.join(f.root, 'server.cjs'), ready = path.join(f.root, 'ready');
  await fs.writeFile(childScript, `process.on('SIGTERM',()=>{});require('fs').writeFileSync(${JSON.stringify(ready)},String(process.pid));setInterval(()=>{},1000);`);
  await fs.writeFile(parentScript, `require('child_process').spawn(process.execPath,[${JSON.stringify(childScript)}],{stdio:'ignore'});require('readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.id)process.stdout.write(JSON.stringify({id:m.id,result:{}})+'\\n');});`);
  const rpc = new CodexRpc(process.execPath, { args: [parentScript], cwd: f.root });
  t.after(() => rpc.close());
  await rpc.initialize(); await waitFor(async () => fs.stat(ready).then(() => true, () => false));
  const pid = Number(await fs.readFile(ready, 'utf8'));
  t.after(() => { try { process.kill(pid, 'SIGKILL'); } catch {} });
  const closing = rpc.close(); assert.equal(rpc.close(), closing); await closing;
  await waitFor(async () => { try { return (await fs.readFile(`/proc/${pid}/stat`, 'utf8')).split(' ')[2] === 'Z'; } catch { return true; } });
});
