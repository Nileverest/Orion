import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeProviders, fixture, waitFor } from './helpers.js';
import { Store } from '../server/store.js';
import { SessionManager } from '../server/sessions.js';

async function workspace(t, providers = fakeProviders()) {
  const f = await fixture({ providers });
  t.after(f.close);
  const project = (await f.request('/projects', { path: f.projectDir })).data;
  const create = async input => {
    const result = await f.request('/sessions', { projectId: project.id, provider: 'codex', ...input });
    assert.equal(result.status, 201);
    return result.data;
  };
  return { ...f, projectId: project.id, create };
}

test('new sessions bypass approvals by default, respecting explicit choices and job settings', async t => {
  const { request, create, projectId, runtime } = await workspace(t);
  for (const provider of ['claude', 'codex']) {
    const manual = await create({ provider, permissionMode: 'default' });
    assert.equal((await create({ provider })).permissionMode, 'bypass');
    assert.equal((await request(`/sessions/${manual.id}`)).data.permissionMode, 'default');
  }
  const job = (await request('/jobs', {
    name: 'Agent', projectId, kind: 'agent', cron: '* * * * *', provider: 'claude', prompt: 'question',
  })).data;
  const run = (await request(`/jobs/${job.id}/run`, {})).data;
  const path = `/sessions/${run.sessionId}`;
  const session = (await request(path)).data;
  assert.equal(session.permissionMode, 'default');
  await request(path + '/queue', { text: 'Follow up' });
  await request(path + '/input', { requestId: session.pendingInput.id, text: 'Green' });
  await waitFor(() => runtime.store.get('sessions', session.id).usage.inputTokens === 34);
  const result = (await request(`/runs/${run.id}`)).data;
  assert.equal(result.status, 'finished');
  assert.match(result.output, /Green/);
  assert.doesNotMatch(result.output, /Follow up/);
});

test('queued messages run once in order after provider completion, using the latest edits and resume ID', async t => {
  const providers = fakeProviders();
  const calls = [];
  const gate = Promise.withResolvers();
  providers.get('codex').run = async ctx => {
    calls.push([ctx.prompt, ctx.session.providerSessionId]);
    ctx.setProviderSessionId('saved-thread');
    ctx.emit('message', { role: 'assistant', text: 'Reply to ' + ctx.prompt });
    if (ctx.prompt === 'first') {
      ctx.signal.addEventListener('abort', gate.resolve, { once: true });
      await gate.promise;
    }
  };
  const { request, runtime, create } = await workspace(t, providers);
  const { id } = await create({ prompt: 'first' });
  const path = `/sessions/${id}`;
  const queue = path + '/queue';
  const added = await request(queue, { text: 'second' });
  assert.equal(added.status, 201);
  const item = queue + '/' + added.data.id;
  const discarded = (await request(queue, { text: 'discard' })).data;
  await request(queue, { text: 'third' });
  const edited = await request(item, { text: 'updated', revision: 1 }, 'PATCH');
  assert.equal(edited.data.revision, 2);
  assert.equal((await request(item, { text: 'stale', revision: 1 }, 'PATCH')).status, 409);
  assert.equal((await request(queue + '/' + discarded.id, undefined, 'DELETE')).status, 200);
  assert.deepEqual((await request(path)).data.queuedMessages.map(m => m.text), ['updated', 'third']);
  assert.deepEqual(calls, [['first', null]]);
  const transcript = () => runtime.store.events(id).filter(e => e.type === 'message').map(e => e.data.text);
  assert.deepEqual(transcript(), ['first', 'Reply to first']);
  gate.resolve();
  await waitFor(() => calls.length === 3);
  assert.deepEqual(calls, [['first', null], ['updated', 'saved-thread'], ['third', 'saved-thread']]);
  assert.deepEqual(transcript(), ['first', 'Reply to first', 'updated', 'Reply to updated', 'third', 'Reply to third']);
  assert.deepEqual((await request(path)).data.queuedMessages, []);
  assert.equal((await request(item, { text: 'late', revision: 2 }, 'PATCH')).status, 409);
  assert.equal((await request(item, undefined, 'DELETE')).status, 409);
  assert.equal((await request(queue, { text: 'late' })).status, 409);
});

test('queue validates input and session attachments without answering a pending question', async t => {
  const { base, request, config, create, runtime } = await workspace(t);
  const session = await create({ prompt: 'question' });
  const path = `/sessions/${session.id}`;
  const other = await create({ prompt: 'wait' });
  const queue = path + '/queue';
  assert.equal((await fetch(base + '/api' + queue, { method: 'POST' })).status, 401);
  assert.equal((await request(queue, { text: ' ' })).status, 400);
  const body = new FormData();
  body.append('files', new Blob(['attachment']), 'queued.txt');
  const upload = await fetch(base + '/api' + path + '/attachments', {
    method: 'POST', headers: { 'X-API-Key': config.apiKey }, body,
  });
  const [file] = await upload.json();
  const input = { text: '', attachmentIds: [file.id] };
  const otherQueue = `/sessions/${other.id}/queue`;
  assert.equal((await request(otherQueue, input)).status, 400);
  const queued = (await request(queue, input)).data;
  assert.deepEqual(queued.attachments, [file]);
  assert.equal(queued.attachments[0].path, undefined);
  assert.equal((await request(otherQueue + '/' + queued.id, undefined, 'DELETE')).status, 409);
  const item = queue + '/' + queued.id;
  assert.equal((await request(item, { text: '', revision: 1 }, 'PATCH')).status, 400);
  const state = (await request(path)).data;
  assert.equal(state.status, 'needs_input');
  assert.deepEqual(state.queuedMessages, [queued]);
  assert.equal((await request(path + '/input', { requestId: state.pendingInput.id, text: 'Blue' })).status, 200);
  await waitFor(() => runtime.store.get('sessions', session.id).status === 'finished');
  const messages = (await request(path + '/events')).data.filter(e => e.type === 'message');
  assert.match(messages[1].data.text, /Blue/);
  assert.deepEqual(messages[2].data.attachments, [file]);
  assert.match(messages[3].data.text, /received 1 attachments/);
});

test('stop and provider failure keep pending messages paused until explicitly resumed', async t => {
  const { request, create, runtime } = await workspace(t);
  const { id } = await create({ prompt: 'wait' });
  const path = `/sessions/${id}`;
  const first = (await request(path + '/queue', { text: 'fail' })).data;
  const last = (await request(path + '/queue', { text: 'final' })).data;
  const resume = message => request(`${path}/queue/${message.id}/resume`, {});
  assert.equal((await resume(first)).status, 409);
  await request(path + '/stop', {});
  const stopped = (await request(path)).data;
  assert.equal(stopped.status, 'cancelled');
  assert.equal(stopped.queuePaused, true);
  assert.deepEqual(stopped.queuedMessages, [first, last]);
  assert.equal((await resume(last)).status, 409);
  assert.equal((await resume(first)).status, 202);
  await waitFor(() => runtime.store.get('sessions', id).status === 'failed');
  const failed = (await request(path)).data;
  assert.equal(failed.queuePaused, true);
  assert.deepEqual(failed.queuedMessages, [last]);
  await request(path + '/messages', { text: 'separate task' });
  await waitFor(() => runtime.store.get('sessions', id).status === 'finished');
  assert.equal((await request(path)).data.queuePaused, true);
  assert.equal((await resume(last)).status, 202);
  await waitFor(() => runtime.store.get('sessions', id).usage.inputTokens === 34);
  assert.deepEqual((await request(path)).data.queuedMessages, []);
});

test('interruption retains queued messages in SQLite, session deletion removes them', async t => {
  const { request, create, runtime, config } = await workspace(t);
  const { id } = await create({ prompt: 'wait' });
  const path = `/sessions/${id}`;
  const queued = (await request(path + '/queue', { text: 'pending' })).data;
  await runtime.sessions.stop(id, 'interrupted');
  const db = new Store(config.dataDir);
  try {
    db.patch('sessions', id, { status: 'running' });
    db.recover();
    const sessions = new SessionManager(db, fakeProviders());
    const recovered = sessions.detail(id);
    assert.equal(recovered.status, 'interrupted');
    assert.equal(recovered.queuePaused, true);
    assert.deepEqual(recovered.queuedMessages, [queued]);
    assert.equal(db.events(id).filter(e => e.type === 'message').length, 1);
  } finally { db.close(); }
  assert.equal((await request(path, undefined, 'DELETE')).status, 200);
  assert.equal(runtime.store.get('queues', id), null);
});

test('a failed transcript write leaves the queued message intact and never starts the next turn', async t => {
  const { request, create, runtime } = await workspace(t);
  const { id } = await create({ prompt: 'question' });
  const path = `/sessions/${id}`;
  const queued = (await request(path + '/queue', { text: 'next' })).data;
  const { store, sessions } = runtime;
  store.db.exec(`CREATE TEMP TRIGGER block_prompt BEFORE INSERT ON events
    WHEN NEW.type='message' AND json_extract(NEW.data, '$.role')='user'
    BEGIN SELECT RAISE(ABORT, 'simulated failure'); END`);
  const changes = [];
  store.on('change', change => changes.push(change));
  await request(path + '/input', { requestId: sessions.detail(id).pendingInput.id, text: 'Blue' });
  await waitFor(() => sessions.detail(id).queuePaused);
  assert.equal(sessions.active.has(id), false);
  assert.deepEqual(sessions.detail(id).queuedMessages, [queued]);
  assert.match(sessions.detail(id).error, /queue/);
  assert.equal(changes.some(change => change.entity === 'queue'), false);
  assert.equal(store.events(id).filter(e => e.type === 'message').length, 2);
  store.db.exec('DROP TRIGGER block_prompt');
  assert.equal((await request(`${path}/queue/${queued.id}/resume`, {})).status, 202);
  await waitFor(() => sessions.detail(id).usage.inputTokens === 34);
  assert.deepEqual(sessions.detail(id).queuedMessages, []);
});
