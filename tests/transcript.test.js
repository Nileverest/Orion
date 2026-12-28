import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTranscript } from '../client/transcript.js';

test('only consecutive events share a group, including activity before and after replies', () => {
  const rows = buildTranscript([
    { id: 1, type: 'message', data: { role: 'user', text: 'Check this' } },
    { id: 2, type: 'status', data: { status: 'running' } },
    { id: 3, type: 'message', data: { role: 'assistant', text: 'Checking…' } },
    { id: 4, type: 'tool', data: { name: 'webSearch' } },
    { id: 5, type: 'activity', data: { name: 'Read' } },
    { id: 6, type: 'message', data: { role: 'assistant', text: 'Found it' } },
    { id: 7, type: 'message', data: { role: 'assistant', text: 'Done' } },
    { id: 8, type: 'usage', data: { outputTokens: 12 } },
    { id: 9, type: 'status', data: { status: 'finished' } },
    { id: 10, type: 'message', data: { role: 'user', text: 'Again' } },
    { id: 11, type: 'error', data: { message: 'Connection lost' } },
    { id: 12, type: 'status', data: { status: 'failed' } },
  ]);
  assert.deepEqual(rows.map(row => row.type === 'message' ? row.data.text : row.events.map(event => event.id)), [
    'Check this', [2], 'Checking…', [4, 5], 'Found it', 'Done', [8, 9], 'Again', [11, 12],
  ]);
  assert.equal(rows.at(-1).status, 'failed');
});

test('a completed message supersedes its preview and keeps its recorded position', () => {
  const events = [
    { id: 1, type: 'tool', data: { name: 'Read' } },
    { id: 2, type: 'delta', data: { text: 'Part' } },
    { id: 3, type: 'tool', data: { name: 'webSearch' } },
    { id: 4, type: 'delta', data: { text: 'ial' } },
  ];
  const live = buildTranscript(events);
  assert.deepEqual(live.map(row => row.id), [1, 2, 3]);
  assert.equal(live[1].data.text, 'Partial');
  assert.equal(live[1].streaming, true);

  const finished = buildTranscript([
    ...events,
    { id: 5, type: 'message', data: { role: 'assistant', text: 'Complete' } },
    { id: 6, type: 'usage', data: { outputTokens: 12 } },
  ]);
  assert.deepEqual(finished.map(row => row.id), [1, 5, 6]);
  assert.deepEqual(finished[0].events.map(event => event.id), [1, 3]);
  assert.equal(finished[1].data.text, 'Complete');
  assert.ok(!finished[1].streaming);
  assert.deepEqual(finished[2].events.map(event => event.id), [6]);
});

test('a new prompt preserves an interrupted stream and its trailing events', () => {
  const rows = buildTranscript([
    { id: 1, type: 'delta', data: { text: 'Partial reply' } },
    { id: 2, type: 'status', data: { status: 'interrupted' } },
    { id: 3, type: 'message', data: { role: 'user', text: 'Continue' } },
    { id: 4, type: 'message', data: { role: 'assistant', text: 'Resumed' } },
  ]);
  assert.deepEqual(rows.map(row => row.id), [1, 2, 3, 4]);
  assert.equal(rows[0].data.text, 'Partial reply');
  assert.equal(rows[1].status, 'interrupted');
});
