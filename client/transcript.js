// Each visible message separates runs of activity. Key a run by its first
// event so appending events doesn't close an expanded group.
function appendDetail(rows, event) {
  let group = rows.at(-1);
  if (group?.type !== 'details') {
    group = { id: event.id, type: 'details', events: [] };
    rows.push(group);
  }
  group.events.push(event);
  if (event.type === 'status') group.status = event.data?.status || event.data?.to;
}

export function buildTranscript(events) {
  const rows = [];
  let stream = null;
  const duringStream = [];

  // Deltas are a temporary preview. Once the full reply arrives, use its
  // recorded position so intervening tools stay ahead of the reply.
  function finishStream(nextRole) {
    if (!stream) return;
    if (nextRole !== 'assistant') rows.push(stream);
    for (const event of duringStream) appendDetail(rows, event);
    duringStream.length = 0;
    stream = null;
  }

  for (const event of events) {
    if (event.type === 'message') {
      finishStream(event.data.role);
      rows.push(event);
    } else if (event.type === 'delta') {
      stream ??= { id: event.id, type: 'message', data: { role: 'assistant', text: '' }, streaming: true };
      stream.data.text += event.data?.text || '';
    } else if (stream) {
      duringStream.push(event);
    } else {
      appendDetail(rows, event);
    }
  }
  finishStream();
  return rows;
}
