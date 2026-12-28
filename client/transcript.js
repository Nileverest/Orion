// A user message starts a turn. Provider events can arrive on either side of
// assistant text, including usage updates after the final message.
export function buildTurns(events) {
  const turns = [];
  let turn;
  for (const event of events) {
    const { id, type, data = {} } = event;
    const isPrompt = type === 'message' && data.role === 'user';
    if (isPrompt || !turn) {
      turn = { key: id, prompt: isPrompt ? data : null, messages: [], details: [] };
      turns.push(turn);
    }
    if (isPrompt) continue;

    const last = turn.messages.at(-1);
    if (type === 'delta') {
      if (!last?.streaming) {
        turn.messages.push({ key: id, data: { role: 'assistant', text: '' }, streaming: true });
      }
      turn.messages.at(-1).data.text += data.text || '';
    } else if (type === 'message') {
      if (last?.streaming) turn.messages.pop();
      turn.messages.push({ key: id, data });
    } else {
      turn.details.push(event);
      if (type === 'status') turn.status = data.status || data.to;
    }
  }
  return turns;
}
