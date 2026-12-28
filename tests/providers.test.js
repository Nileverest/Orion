import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createProviders } from '../server/providers/index.js';
import { createClaudeProvider, claudeUsage, claudeQuota } from '../server/providers/claude.js';
import { answerCodexRequest, codexQuota, createCodexProvider } from '../server/providers/codex.js';
import { CodexRpc } from '../server/providers/rpc.js';
import { providerEnvironment, publicDetails, newerVersion, serializedInput } from '../server/providers/common.js';

function context(overrides = {}) {
  const events = [], requests = [];
  const result = { session: { providerSessionId: null, permissionMode: 'default', usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 } },
    project: { path: tmpdir() }, prompt: 'Hello', attachments: [], signal: new AbortController().signal,
    emit(type, data) { events.push({ type, data }); },
    async requestInput(request) { requests.push(request); return { decision: 'allow', answers: Object.fromEntries((request.questions || []).map(q => [q.id, ['Blue', 'Green']])) }; },
    setProviderSessionId(id) { result.session.providerSessionId = id; }, events, requests, ...overrides };
  return result;
}
function mockSdk(messages, check) {
  let closed = false;
  return { get closed() { return closed; }, query(args) {
    const stream = (async function* () { await check?.(args); yield* messages; })();
    stream.close = () => { closed = true; };
    return stream;
  } };
}
class FakeRpc extends EventEmitter {
  constructor(run) { super(); this.requests = []; this.closed = false; this.run = run; }
  async initialize() {}
  async request(method, params) { this.requests.push({ method, params }); return this.run?.(method, params, this) || {}; }
  async close() { this.closed = true; }
  reply(id, result) { this.replies ||= []; this.replies.push({ id, result }); }
  reject(id, message) { this.rejections ||= []; this.rejections.push({ id, message }); }
  notification(method, params) { this.emit('notification', { method, params }); }
}

test('provider factory implements exact Map surface', async () => {
  const providers = createProviders();
  assert.deepEqual([...providers.keys()], ['claude', 'codex']);
  for (const [id, provider] of providers) {
    assert.equal(provider.id, id);
    for (const name of ['inspect', 'run', 'update', 'close']) assert.equal(typeof provider[name], 'function');
    await provider.close();
  }
});

test('Claude cumulative usage subtracts resumed totals including cache and subagents', () => {
  const result = { total_cost_usd: 0.7, modelUsage: {
    main: { inputTokens: 30, cacheReadInputTokens: 100, cacheCreationInputTokens: 50, outputTokens: 20 },
    child: { inputTokens: 40, outputTokens: 10 },
  } };
  assert.deepEqual(claudeUsage(result, { inputTokens: 150, outputTokens: 12, costUsd: 0.5 }, true), { inputTokens: 70, outputTokens: 18, costUsd: 0.19999999999999996 });
  assert.deepEqual(claudeUsage({ usage: { input_tokens: 4, output_tokens: 3 }, total_cost_usd: 0.01 }, { inputTokens: 100, outputTokens: 20, costUsd: 1 }, true), { inputTokens: 4, outputTokens: 3, costUsd: 0.01 });
});

test('Claude preserves resume, model, effort and bypass questions without duplicated answer', async () => {
  const ctx = context();
  ctx.session = { providerSessionId: 'saved-id', permissionMode: 'bypass', model: 'live-model', effort: 'high', usage: { inputTokens: 8, outputTokens: 2, costUsd: 0.1 } };
  const sdk = mockSdk([
    { type: 'system', subtype: 'init', session_id: 'saved-id', uuid: 'init' },
    { type: 'assistant', uuid: 'answer', message: { content: [{ type: 'text', text: 'Selected Blue and Green' }, { type: 'thinking', thinking: 'Never persist this' }] } },
    { type: 'result', subtype: 'success', session_id: 'saved-id', result: 'Selected Blue and Green', total_cost_usd: 0.2, modelUsage: { model: { inputTokens: 20, outputTokens: 7 } } },
  ], async ({ options }) => {
    assert.equal(options.resume, 'saved-id'); assert.equal(options.model, 'live-model'); assert.equal(options.effort, 'high');
    assert.equal(options.permissionMode, 'bypassPermissions');
    const hook = options.hooks.PreToolUse[0].hooks[0];
    const input = { questions: [{ question: 'Colors?', options: [{ label: 'Blue' }, { label: 'Green' }], multiSelect: true }] };
    const answer = await hook({ tool_input: input, tool_use_id: 'ask1' }, 'ask1', { signal: ctx.signal });
    assert.deepEqual(answer.hookSpecificOutput.updatedInput.answers, { 'Colors?': 'Blue, Green' });
    await hook({ tool_input: input, tool_use_id: 'ask1' }, 'ask1', { signal: ctx.signal });
  });
  const provider = createClaudeProvider({}, { getSdk: async () => sdk });
  await provider.run(ctx);
  assert.equal(ctx.requests.length, 1);
  assert.equal(ctx.events.filter(e => e.type === 'message').length, 1);
  assert.deepEqual(ctx.events.find(e => e.type === 'usage').data, { inputTokens: 12, outputTokens: 5, costUsd: 0.1 });
  assert.equal(JSON.stringify(ctx.events).includes('Never persist this'), false);
  assert.equal(sdk.closed, true);
});

test('Claude errors and default permission denial terminate cleanly', async () => {
  const ctx = context({ requestInput: async () => ({ decision: 'deny', text: 'No' }) });
  const sdk = mockSdk([{ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Provider failure'], usage: { input_tokens: 5, output_tokens: 2 } }], async ({ options }) => {
    assert.equal((await options.canUseTool('Bash', { command: 'pwd' }, { signal: ctx.signal })).behavior, 'deny');
  });
  await assert.rejects(createClaudeProvider({}, { getSdk: async () => sdk }).run(ctx), /Provider failure/);
  assert.equal(sdk.closed, true);
  assert.equal(ctx.events.filter(e => e.type === 'usage').length, 1);
});

test('Codex maps question answers even when bypass permissions are configured', async () => {
  const ctx = context(); ctx.session.permissionMode = 'bypass';
  const answer = await answerCodexRequest({ method: 'item/tool/requestUserInput', params: { questions: [{ id: 'color', question: 'Colors?', options: [{ label: 'Blue' }] }] } }, ctx);
  assert.deepEqual(answer, { answers: { color: { answers: ['Blue', 'Green'] } } });
  assert.equal(ctx.requests[0].kind, 'question');
  await assert.rejects(answerCodexRequest({ method: 'unknown/request' }, ctx), /does not support/);
});

test('Codex maps approvals and typed MCP elicitation without granting persistent approval', async () => {
  const ctx = context({ requestInput: async () => ({ decision: 'deny', answers: { enabled: 'true', count: '3' } }) });
  assert.deepEqual(await answerCodexRequest({ method: 'item/fileChange/requestApproval', params: {} }, ctx), { decision: 'decline' });
  assert.deepEqual(await answerCodexRequest({ method: 'item/permissions/requestApproval', params: { permissions: { network: { enabled: true } } } }, ctx), { permissions: {}, scope: 'turn' });
  const form = await answerCodexRequest({ method: 'mcpServer/elicitation/request', params: { mode: 'form', requestedSchema: { properties: { enabled: { type: 'boolean' }, count: { type: 'number' } } } } }, ctx);
  assert.deepEqual(form.content, { enabled: true, count: 3 });
});

test('pending question can be aborted without user input', async () => {
  const controller = new AbortController();
  const request = answerCodexRequest({ method: 'item/tool/requestUserInput', params: { questions: [] } }, context({ signal: controller.signal, requestInput: () => new Promise(() => {}) }));
  controller.abort();
  await assert.rejects(request, { name: 'AbortError' });
});

test('Codex run resumes exact owned thread and accounts repeated totals once', async () => {
  const rpc = new FakeRpc((method, params, socket) => {
    if (method === 'thread/resume') return { thread: { id: 'saved-thread' }, model: 'selected-model' };
    if (method === 'turn/start') {
      setImmediate(() => {
        socket.notification('item/completed', { threadId: 'unrelated-thread', item: { id: 'private', type: 'agentMessage', text: 'Do not expose' } });
        socket.notification('thread/tokenUsage/updated', { threadId: 'saved-thread', tokenUsage: { total: { inputTokens: 120, outputTokens: 30 } } });
        socket.notification('thread/tokenUsage/updated', { threadId: 'saved-thread', tokenUsage: { total: { inputTokens: 120, outputTokens: 30 } } });
        socket.notification('item/completed', { threadId: 'saved-thread', item: { id: 'msg', type: 'agentMessage', text: 'Answer' } });
        socket.notification('item/completed', { threadId: 'saved-thread', item: { id: 'reason', type: 'reasoning', content: ['Secret reasoning'], summary: ['Private'] } });
        socket.notification('turn/completed', { threadId: 'saved-thread', turn: { id: 'turn1', status: 'completed', items: [{ id: 'msg', type: 'agentMessage', text: 'Answer' }] } });
      });
      return { turn: { id: 'turn1' } };
    }
  });
  const ctx = context();
  ctx.session = { providerSessionId: 'saved-thread', permissionMode: 'bypass', model: 'selected-model', effort: 'high', usage: { inputTokens: 100, outputTokens: 20 } };
  await createCodexProvider({}, { rpcFactory: () => rpc }).run(ctx);
  assert.deepEqual(rpc.requests.map(r => r.method), ['thread/resume', 'turn/start']);
  assert.equal(rpc.requests[0].params.sandbox, 'danger-full-access');
  assert.equal(rpc.requests[0].params.threadId, 'saved-thread');
  assert.equal(rpc.requests[1].params.effort, 'high');
  assert.deepEqual(ctx.events.filter(e => e.type === 'usage').map(e => e.data), [{ inputTokens: 20, outputTokens: 10, costUsd: 0 }]);
  assert.equal(ctx.events.filter(e => e.type === 'message').length, 1);
  assert.equal(JSON.stringify(ctx.events).includes('Secret reasoning'), false);
  assert.equal(JSON.stringify(ctx.events).includes('Do not expose'), false);
  assert.equal(rpc.closed, true);
});

test('Codex cancellation sends interrupt and closes its process', async () => {
  const controller = new AbortController();
  const rpc = new FakeRpc((method) => {
    if (method === 'thread/start') return { thread: { id: 'new' } };
    if (method === 'turn/start') { setImmediate(() => controller.abort()); return { turn: { id: 'turn' } }; }
  });
  await assert.rejects(createCodexProvider({}, { rpcFactory: () => rpc }).run(context({ signal: controller.signal })), { name: 'AbortError' });
  assert.equal(rpc.requests.some(r => r.method === 'turn/interrupt'), true);
  assert.equal(rpc.closed, true);
});

test('current Codex async choice messages open input cards and continue the same thread', async () => {
  let turns = 0;
  const rpc = new FakeRpc((method, params, socket) => {
    if (method === 'thread/start') return { thread: { id: 'choices-thread' } };
    if (method === 'turn/start') {
      const index = ++turns;
      if (index === 2) assert.match(params.input[0].text, /Colors\?: Blue, Green/);
      setImmediate(() => {
        if (index === 1) socket.notification('item/completed', { threadId: 'choices-thread', item: { type: 'agentMessage', id: 'question-item', text: 'Choose colors', delivery: 'async', questions: [{ title: 'Colors?', options: ['Blue', 'Green'] }] } });
        else socket.notification('item/completed', { threadId: 'choices-thread', item: { type: 'agentMessage', id: 'answer-item', text: 'You chose Blue and Green' } });
        socket.notification('turn/completed', { threadId: 'choices-thread', turn: { id: `turn${index}`, status: 'completed', items: [] } });
      });
      return { turn: { id: `turn${index}` } };
    }
  });
  const ctx = context(); ctx.session.permissionMode = 'bypass';
  await createCodexProvider({}, { rpcFactory: () => rpc }).run(ctx);
  assert.equal(ctx.requests.length, 1);
  assert.deepEqual(ctx.requests[0].questions[0].options, [{ label: 'Blue' }, { label: 'Green' }]);
  assert.equal(turns, 2);
  assert.equal(rpc.requests.filter(r => r.method === 'thread/start').length, 1);
  assert.equal(ctx.events.filter(e => e.type === 'message').at(-1).data.text, 'You chose Blue and Green');
});

test('simultaneous provider inputs are serialized and queued inputs respect cancellation', async () => {
  const controller = new AbortController();
  let finish, count = 0;
  const ctx = serializedInput(context({ signal: controller.signal, requestInput: async () => { count++; return new Promise(resolve => { finish = resolve; }); } }));
  const first = ctx.requestInput({ kind: 'permission' });
  const second = ctx.requestInput({ kind: 'question' });
  second.catch(() => {});
  await Promise.resolve();
  assert.equal(count, 1);
  finish({ decision: 'allow' });
  await first;
  controller.abort();
  await assert.rejects(second, { name: 'AbortError' });
});

test('Codex persists separate parent and subagent counters across resume', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orion-usage-test-'));
  const ctx = context();
  let turns = 0;
  const sockets = [];
  const factory = () => {
    const rpc = new FakeRpc((method, params, socket) => {
      if (method === 'thread/start' || method === 'thread/resume') return { thread: { id: 'parent' } };
      if (method === 'turn/start') {
        const index = ++turns;
        setImmediate(() => {
          socket.notification('thread/tokenUsage/updated', { threadId: 'parent', tokenUsage: { total: { inputTokens: index * 100, outputTokens: index * 10 } } });
          if (index === 1) {
            socket.notification('thread/started', { thread: { id: 'child', parentThreadId: 'parent' } });
            socket.notification('thread/tokenUsage/updated', { threadId: 'child', tokenUsage: { total: { inputTokens: 300, outputTokens: 20 } } });
          }
          socket.notification('turn/completed', { threadId: 'parent', turn: { id: `turn${index}`, status: 'completed' } });
        });
        return { turn: { id: `turn${index}` } };
      }
    });
    sockets.push(rpc); return rpc;
  };
  try {
    await createCodexProvider({ dataDir: directory }, { rpcFactory: factory }).run(ctx);
    ctx.session.usage = { inputTokens: 400, outputTokens: 30, costUsd: 0 };
    await createCodexProvider({ dataDir: directory }, { rpcFactory: factory }).run(ctx);
    assert.deepEqual(ctx.events.filter(e => e.type === 'usage').map(e => e.data.inputTokens), [100, 300, 100]);
    assert.equal(sockets.every(socket => socket.closed), true);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('Codex provider failure and initialization failure close resources', async () => {
  const rpc = new FakeRpc((method, params, socket) => {
    if (method === 'thread/start') return { thread: { id: 'new' } };
    if (method === 'turn/start') { setImmediate(() => socket.emit('failure', new Error('process died'))); return { turn: { id: 'turn' } }; }
  });
  await assert.rejects(createCodexProvider({}, { rpcFactory: () => rpc }).run(context()), /process died/);
  assert.equal(rpc.closed, true);
  const broken = new FakeRpc(); broken.initialize = async () => { throw new Error('bad init'); };
  await assert.rejects(createCodexProvider({}, { rpcFactory: () => broken }).run(context()), /bad init/);
  assert.equal(broken.closed, true);
});

test('Codex discovers all model pages and quota without enumerating sessions', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orion-provider-test-'));
  const rpc = new FakeRpc((method, params) => {
    if (method === 'model/list') return { data: [{ model: params.cursor ? 'model-b' : 'model-a', displayName: 'Live model', supportedReasoningEfforts: [{ reasoningEffort: 'ultra' }], defaultReasoningEffort: 'ultra', isDefault: !params.cursor }], nextCursor: params.cursor ? null : 'next' };
    if (method === 'account/rateLimits/read') return { rateLimits: { primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1900000000 } } };
    throw new Error(`Unexpected method ${method}`);
  });
  try {
    const provider = createCodexProvider({ dataDir: directory }, { rpcFactory: () => rpc, command: async () => ({ stdout: 'codex-cli 1.2.3' }), latestVersion: async () => '1.3.0' });
    const info = await provider.inspect();
    assert.deepEqual(info.models.map(m => m.id), ['model-a', 'model-b']);
    assert.deepEqual(info.models[0].efforts, ['ultra']);
    assert.equal(info.updateAvailable, true); assert.equal(info.quota.supported, true); assert.equal(rpc.closed, true);
    assert.equal((await provider.inspect()).models.length, 2);
    assert.equal(rpc.requests.length, 3);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('Claude model and experimental quota discovery sends no prompt or transcript scan', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orion-claude-inspect-'));
  let closed = false, usageOptions;
  const sdk = { query({ prompt, options }) {
    assert.equal(typeof prompt[Symbol.asyncIterator], 'function');
    assert.equal(options.persistSession, false);
    return { close() { closed = true; },
      async supportedModels() { return [{ value: 'discovered-model', displayName: 'Discovered', supportedEffortLevels: ['high', 'max'] }]; },
      async usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(options) { usageOptions = options; return { rate_limits_available: true, rate_limits: { five_hour: { utilization: 42 } } }; },
    };
  } };
  try {
    const provider = createClaudeProvider({ dataDir: directory }, { getSdk: async () => sdk, command: async () => ({ stdout: '2.1.358 (Claude Code)' }), latestVersion: async () => '2.1.358' });
    const info = await provider.inspect();
    assert.equal(info.models[0].id, 'discovered-model');
    assert.deepEqual(info.models[0].efforts, ['high', 'max']);
    assert.deepEqual(usageOptions, { skipBehaviors: true });
    assert.equal(info.quota.windows[0].usedPercent, 42); assert.equal(closed, true);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('quota availability is factual and percentages keep provider units', () => {
  assert.equal(codexQuota({}).supported, false);
  assert.equal(claudeQuota({ rate_limits_available: false }).supported, false);
  assert.equal(claudeQuota({ rate_limits_available: true, rate_limits: { five_hour: { utilization: 23, resets_at: '2027-01-01T00:00:00Z' } } }).windows[0].usedPercent, 23);
});

test('explicit update is gated, never runs during inspect, and calls only provider updater', async () => {
  const calls = [];
  for (const create of [createClaudeProvider, createCodexProvider]) {
    await assert.rejects(create({}, { command: async (...args) => calls.push(args) }).update(), /disabled/);
    const provider = create({ allowProviderUpdates: true }, { command: async (...args) => { calls.push(args); return { stdout: 'updated', stderr: '' }; } });
    assert.equal((await provider.update()).output, 'updated');
  }
  assert.deepEqual(calls.map(call => call[1]), [['update'], ['update']]);
  assert.equal(newerVersion('2.1.358', '2.1.35'), true);
});

test('provider environment excludes application secrets and public details hide reasoning', () => {
  process.env.ORION_TEST_SECRET = 'application-secret';
  try { assert.equal(providerEnvironment().ORION_TEST_SECRET, undefined); } finally { delete process.env.ORION_TEST_SECRET; }
  const visible = publicDetails({ access_token: 'token', nested: [{ type: 'thinking', thinking: 'private' }, { type: 'text', text: 'public' }] });
  assert.equal(JSON.stringify(visible).includes('private'), false); assert.equal(JSON.stringify(visible).includes('token'), false);
  assert.equal(JSON.stringify(visible).includes('public'), true);
});

test('real stdio RPC handles out-of-order replies, server requests, errors, and process exit', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orion-rpc-test-'));
  const script = join(directory, 'rpc.mjs');
  await writeFile(script, `import { createInterface } from 'node:readline';
const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
createInterface({input:process.stdin}).on('line', line => {
 const m=JSON.parse(line); if(!m.method) return;
 if(m.method==='exit') { process.exit(7); return; }
 if(m.method==='error') { send({id:m.id,error:{code:4,message:'intentional'}}); return; }
 if(m.method==='question') { send({id:'server-q',method:'item/tool/requestUserInput',params:{questions:[]}}); }
 if(m.id!==undefined) setTimeout(()=>send({id:m.id,result:{method:m.method}}),m.method==='slow'?30:1);
});`);
  const rpc = new CodexRpc(process.execPath, { args: [script], cwd: directory });
  try {
    await rpc.initialize();
    const answers = await Promise.all([rpc.request('slow'), rpc.request('fast')]);
    assert.deepEqual(answers.map(x => x.method), ['slow', 'fast']);
    await assert.rejects(rpc.request('error'), /intentional/);
    let question;
    rpc.on('request', request => { question = request; rpc.reply(request.id, { answers: {} }); });
    await rpc.request('question');
    assert.equal(question.id, 'server-q');
    await assert.rejects(rpc.request('exit'), /exited unexpectedly/);
  } finally { await rpc.close(); await rm(directory, { recursive: true, force: true }); }
});
