import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTurns } from '../client/transcript.js';

test('turns keep assistant text in order and collect events even after the final reply', () => {
  const events = [
    { id: 1, type: 'message', data: { role: 'user', text: 'Check this' } },
    { id: 2, type: 'status', data: { status: 'running' } },
    { id: 3, type: 'message', data: { role: 'assistant', text: 'Checking…' } },
    { id: 4, type: 'delta', data: { text: 'Part' } },
    { id: 5, type: 'tool', data: { name: 'Read' } },
    { id: 6, type: 'delta', data: { text: 'ial' } },
  ];
  const [live] = buildTurns(events);
  assert.equal(live.messages.at(-1).data.text, 'Partial');
  assert.equal(live.messages.at(-1).streaming, true);

  const [finished, failed] = buildTurns([
    ...events,
    { id: 7, type: 'message', data: { role: 'assistant', text: 'Done' } },
    { id: 8, type: 'usage', data: { outputTokens: 12 } },
    { id: 9, type: 'status', data: { status: 'finished' } },
    { id: 10, type: 'message', data: { role: 'user', text: 'Again' } },
    { id: 11, type: 'error', data: { message: 'Connection lost' } },
    { id: 12, type: 'status', data: { status: 'failed' } },
  ]);
  assert.equal(finished.key, live.key);
  assert.deepEqual(finished.messages.map(message => message.data.text), ['Checking…', 'Done']);
  assert.deepEqual(finished.details.map(event => event.id), [2, 5, 8, 9]);
  assert.equal(failed.prompt.text, 'Again');
  assert.equal(failed.status, 'failed');
  assert.deepEqual(failed.messages, []);
  assert.deepEqual(failed.details.map(event => event.id), [11, 12]);
});
