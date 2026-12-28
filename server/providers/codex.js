import { CodexRpc } from './rpc.js';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { abortable, abortError, attachmentPrompt, command, inspectionDirectory, latestVersion, newerVersion, number, providerEnvironment, publicDetails, serializedInput, statusError, throwIfAborted, versionOf } from './common.js';

export function codexQuota(payload) {
  const snapshots = payload?.rateLimitsByLimitId ? Object.values(payload.rateLimitsByLimitId) : [payload?.rateLimits];
  const windows = [];
  for (const snapshot of snapshots) if (snapshot) for (const key of ['primary', 'secondary']) {
    const value = snapshot[key];
    if (value && typeof value.usedPercent === 'number') windows.push({
      name: `${snapshot.limitName || snapshot.limitId || 'Codex'} · ${value.windowDurationMins ? `${value.windowDurationMins / 60}h` : key}`,
      usedPercent: value.usedPercent,
      ...(value.resetsAt ? { resetsAt: new Date(value.resetsAt * 1000).toISOString() } : {}),
    });
  }
  return windows.length ? { supported: true, windows, message: 'Account rate limits reported by Codex. Token counts are separate from these windows.' }
    : { supported: false, message: 'This Codex account did not return rate-limit windows (API-key accounts may not provide them).' };
}

export async function answerCodexRequest(message, context) {
  const { method, params = {} } = message;
  if (method === 'item/tool/requestUserInput') {
    const questions = (params.questions || []).map(question => ({ id: question.id, question: question.question, options: question.options || [], multiSelect: Boolean(question.multiSelect) }));
    const response = await abortable(context.requestInput({ kind: 'question', title: 'Codex needs your input', questions }), context.signal);
    return { answers: Object.fromEntries(questions.map(q => {
      const answer = response.answers?.[q.id] ?? response.text ?? '';
      return [q.id, { answers: Array.isArray(answer) ? answer : [String(answer)] }];
    })) };
  }
  if (method === 'mcpServer/elicitation/request') {
    if (params.mode === 'url') {
      const response = await abortable(context.requestInput({ kind: 'permission', title: params.message || 'MCP service needs your input', toolName: params.serverName, input: { url: params.url } }), context.signal);
      return { action: response.decision === 'allow' ? 'accept' : 'decline', content: null, _meta: null };
    }
    const properties = params.requestedSchema?.properties || {};
    const questions = Object.entries(properties).map(([id, schema]) => ({ id, question: schema.title || schema.description || id,
      options: (schema.enum || (schema.type === 'boolean' ? ['true', 'false'] : [])).map(label => ({ label: String(label) })), multiSelect: schema.type === 'array' }));
    const response = await abortable(context.requestInput({ kind: 'question', title: params.message || 'MCP service needs your input', questions }), context.signal);
    const content = Object.fromEntries(questions.map(question => {
      const schema = properties[question.id], value = response.answers?.[question.id] ?? response.text ?? '';
      return [question.id, schema.type === 'boolean' ? value === 'true' : ['number', 'integer'].includes(schema.type) ? Number(value) : value];
    }));
    return { action: 'accept', content, _meta: null };
  }
  if (method.endsWith('/requestApproval') || ['execCommandApproval', 'applyPatchApproval'].includes(method)) {
    // A provider request is authoritative even in bypass mode: some managed
    // policies require a human, and declining must never silently approve it.
    const response = await abortable(context.requestInput({ kind: 'permission', title: params.reason || 'Codex requests approval', toolName: method.split('/')[1] || method, input: publicDetails(params) }), context.signal);
    const allow = response.decision === 'allow';
    if (method === 'item/permissions/requestApproval') return { permissions: allow ? params.permissions : {}, scope: 'turn' };
    if (['execCommandApproval', 'applyPatchApproval'].includes(method)) return { decision: allow ? 'approved' : 'denied' };
    return { decision: allow ? 'accept' : 'decline' };
  }
  throw new Error(`Orion does not support provider request ${method}`);
}

export function createCodexProvider(config = {}, dependencies = {}) {
  const bin = config.codexBin || 'codex';
  const rpcFactory = dependencies.rpcFactory || ((options) => new CodexRpc(bin, options));
  const runCommand = dependencies.command || command;
  const getLatest = dependencies.latestVersion || latestVersion;
  let cached, inspecting, updatedAt = 0, updating = false;
  const connections = new Set();
  const counterPath = id => config.dataDir ? join(config.dataDir, 'provider-state', `codex-${createHash('sha256').update(id).digest('hex')}.json`) : null;
  const descriptor = { id: 'codex', name: 'Codex', installed: false, version: null, latestVersion: null, updateAvailable: false, models: [],
    quota: { supported: false, message: 'Quota has not been read yet.' },
    capabilities: { resume: true, effort: true, permissions: true, questions: true, subagents: true, backgroundTasks: true, usageCost: false, modelDiscovery: 'live app-server catalog', updates: Boolean(config.allowProviderUpdates) } };
  async function connect(cwd, signal) {
    const rpc = rpcFactory({ cwd, env: providerEnvironment() });
    connections.add(rpc);
    const abort = () => rpc.close().catch(() => {});
    signal?.addEventListener('abort', abort, { once: true });
    try { await abortable(rpc.initialize(), signal); return rpc; }
    catch (error) { await rpc.close(); connections.delete(rpc); throw error; }
    finally { signal?.removeEventListener('abort', abort); }
  }
  async function disconnect(rpc) { await rpc.close(); connections.delete(rpc); }
  async function inspect({ refresh = false } = {}) {
    if (!refresh && cached && Date.now() - updatedAt < 300_000) return cached;
    if (inspecting) return inspecting;
    inspecting = (async () => {
      const result = { ...descriptor };
      try { result.version = versionOf((await runCommand(bin, ['--version'])).stdout); result.installed = true; }
      catch (error) { result.error = `Codex unavailable: ${error.message}`; cached = result; updatedAt = Date.now(); return result; }
      const versionTask = getLatest('@openai/codex').then(version => { result.latestVersion = version; }, error => { result.updateCheckError = error.message; });
      let rpc;
      try {
        rpc = await connect(await inspectionDirectory(config));
        rpc.on('request', message => rpc.reject(message.id, 'Interactive requests require an active Orion session'));
        const outcomes = await Promise.allSettled([
          (async () => {
            const models = [], cursors = new Set();
            let cursor = null;
            do {
              const page = await rpc.request('model/list', { cursor, limit: 100, includeHidden: false });
              for (const model of page.data || []) models.push({ id: model.model || model.id, name: model.displayName || model.model || model.id, description: model.description,
                efforts: (model.supportedReasoningEfforts || []).map(value => typeof value === 'string' ? value : value.reasoningEffort),
                defaultEffort: model.defaultReasoningEffort, isDefault: Boolean(model.isDefault) });
              cursor = page.nextCursor;
              if (cursor && cursors.has(cursor)) throw new Error('Codex returned a repeated model cursor');
              if (cursor) cursors.add(cursor);
            } while (cursor);
            return models;
          })(), rpc.request('account/rateLimits/read', {}),
        ]);
        if (outcomes[0].status === 'fulfilled') { result.models = outcomes[0].value; result.modelsUpdatedAt = new Date().toISOString(); }
        else { result.models = cached?.models || []; result.error = `Model discovery failed: ${outcomes[0].reason.message}`; }
        result.quota = outcomes[1].status === 'fulfilled' ? codexQuota(outcomes[1].value) : { supported: false, message: `Codex quota unavailable: ${outcomes[1].reason.message}` };
      } catch (error) { result.error = error.message; }
      finally { if (rpc) await disconnect(rpc); }
      await versionTask;
      result.updateAvailable = newerVersion(result.latestVersion, result.version);
      cached = result; updatedAt = Date.now(); return result;
    })();
    try { return await inspecting; } finally { inspecting = null; }
  }
  async function run(context) {
    if (updating) throw statusError('Codex is updating', 409);
    throwIfAborted(context.signal);
    context = serializedInput(context);
    const { session, project, emit } = context;
    const rpc = await connect(project.path, context.signal);
    let threadId = session.providerSessionId, turnId, started = false;
    const ownedThreads = new Set(threadId ? [threadId] : []), seenMessages = new Set();
    const questionItems = new Set(), completedTurns = new Set();
    const pendingChoices = new Set();
    const counters = new Map();
    if (threadId) {
      let restored = false;
      const path = counterPath(threadId);
      if (path) try {
        const saved = JSON.parse(await readFile(path, 'utf8'));
        for (const [id, value] of saved) counters.set(id, { inputTokens: number(value.inputTokens), outputTokens: number(value.outputTokens) });
        restored = counters.has(threadId);
      } catch {}
      if (!restored) counters.set(threadId, { inputTokens: number(session.usage?.inputTokens), outputTokens: number(session.usage?.outputTokens) });
    }
    let resolveDone, rejectDone;
    const done = new Promise((resolve, reject) => { resolveDone = resolve; rejectDone = reject; });
    // A rejection can arrive during thread/start; mark it handled until awaited.
    done.catch(() => {});
    const fail = error => rejectDone(error);
    const captureQuestions = item => {
      if (!item.questions?.length || questionItems.has(item.id)) return;
      questionItems.add(item.id);
      const questions = item.questions.map((question, index) => ({ id: String(index), question: question.title,
        options: (question.options || []).map(label => ({ label })), multiSelect: false }));
      const answer = context.requestInput({ kind: 'question', title: 'Codex needs your input', questions }).then(async response => {
        const selection = questions.map(q => {
          const value = response.answers?.[q.id] ?? response.text ?? '';
          return `${q.question}: ${Array.isArray(value) ? value.join(', ') : String(value)}`;
        }).join('\n');
        throwIfAborted(context.signal);
        // turn/start also accepts input during an active turn. This wakes an
        // async question immediately; after completion it starts a continuation.
        const continuation = await rpc.request('turn/start', { threadId,
          input: [{ type: 'text', text: `Answers to your questions:\n${selection}`, text_elements: [] }],
          ...(session.model ? { model: session.model } : {}), ...(session.effort ? { effort: session.effort } : {}) });
        turnId = continuation.turn?.id || turnId;
      });
      pendingChoices.add(answer);
      answer.then(() => {
        pendingChoices.delete(answer);
        if (!pendingChoices.size && completedTurns.has(turnId)) resolveDone();
      }, fail);
    };
    rpc.on('failure', fail);
    rpc.on('request', message => {
      if (message.params?.threadId && !ownedThreads.has(message.params.threadId)) { rpc.reject(message.id, 'Thread is not owned by this Orion run'); return; }
      answerCodexRequest(message, context).then(result => rpc.reply(message.id, result), error => {
        if (!context.signal?.aborted) rpc.reject(message.id, error.message);
      }).catch(fail);
    });
    rpc.on('notification', ({ method, params = {} }) => {
      try {
        if (method === 'thread/started') {
          const thread = params.thread;
          if (thread?.parentThreadId && ownedThreads.has(thread.parentThreadId)) ownedThreads.add(thread.id);
          else if (!threadId && !started && thread?.id) { threadId = thread.id; ownedThreads.add(threadId); }
        }
        const eventThread = params.threadId || params.thread?.id;
        if (eventThread && !ownedThreads.has(eventThread)) return;
        const child = eventThread && eventThread !== threadId;
        if (method === 'turn/started' && !child && params.turn?.id) turnId = params.turn.id;
        if (method === 'thread/tokenUsage/updated') {
          const usage = params.tokenUsage?.total;
          if (!usage) return;
          const current = { inputTokens: number(usage.inputTokens), outputTokens: number(usage.outputTokens) };
          const previous = counters.get(eventThread) || { inputTokens: 0, outputTokens: 0 };
          counters.set(eventThread, current);
          if (!started) return;
          const delta = { inputTokens: current.inputTokens >= previous.inputTokens ? current.inputTokens - previous.inputTokens : current.inputTokens,
            outputTokens: current.outputTokens >= previous.outputTokens ? current.outputTokens - previous.outputTokens : current.outputTokens, costUsd: 0 };
          if (delta.inputTokens || delta.outputTokens) emit('usage', delta);
          return;
        }
        if (method === 'account/rateLimits/updated') {
          if (cached) cached.quota = codexQuota(params);
          emit('provider', { name: method, ...publicDetails(params) }); return;
        }
        if (method === 'item/started' || method === 'item/completed') {
          const item = params.item;
          if (!item) return;
          if (item.receiverThreadIds) for (const id of item.receiverThreadIds) ownedThreads.add(id);
          if (item.agentThreadId) ownedThreads.add(item.agentThreadId);
          const complete = method === 'item/completed';
          if (item.type === 'userMessage') return;
          if (item.type === 'agentMessage') {
            if (complete && !child) captureQuestions(item);
            if (complete && item.text && !seenMessages.has(item.id)) {
              seenMessages.add(item.id);
              emit(child ? 'activity' : 'message', child ? { name: 'Subagent message', status: 'completed', text: item.text, parentId: eventThread } : { role: 'assistant', text: item.text });
            }
            return;
          }
          const detail = publicDetails(item);
          const activity = ['reasoning', 'plan', 'subAgentActivity', 'collabAgentToolCall', 'sleep', 'contextCompaction'].includes(item.type);
          emit(activity ? 'activity' : 'tool', { ...detail, name: item.tool || item.type, status: item.status || (complete ? 'completed' : 'running'),
            parentId: child ? eventThread : undefined, text: item.type === 'reasoning' ? undefined : item.command || item.text || item.prompt,
            input: publicDetails(item.arguments || item.changes), output: publicDetails(item.aggregatedOutput ?? item.result ?? item.contentItems), threadId: eventThread });
          return;
        }
        if (method.includes('reasoning')) {
          // Only expose a working indicator; private reasoning is not transcript content.
          if (method.endsWith('summaryPartAdded')) emit('activity', { name: 'Thinking', status: 'running', id: params.itemId, parentId: child ? eventThread : undefined });
          return;
        }
        if (method === 'item/agentMessage/delta') return; // Completed items are durable and avoid text duplication.
        if (/outputDelta$|toolProgress|terminalInteraction|background/.test(method)) {
          emit('activity', { name: method, status: 'running', text: params.delta || params.message, id: params.itemId, parentId: child ? eventThread : undefined, ...publicDetails(params) }); return;
        }
        if (method === 'turn/completed' && !child && started) {
          if (turnId && params.turn?.id !== turnId) return;
          const turn = params.turn;
          if (completedTurns.has(turn?.id)) return;
          completedTurns.add(turn?.id);
          for (const item of turn?.items || []) if (item.type === 'agentMessage' && item.text && !seenMessages.has(item.id)) {
            captureQuestions(item); seenMessages.add(item.id); emit('message', { role: 'assistant', text: item.text });
          }
          emit('provider', { name: method, turn: { id: turn?.id, status: turn?.status, error: publicDetails(turn?.error) } });
          if (turn?.status === 'completed') { if (!pendingChoices.size) resolveDone(); }
          else if (turn?.status === 'interrupted') rejectDone(abortError());
          else rejectDone(new Error(turn?.error?.message || `Codex turn ${turn?.status || 'failed'}`));
          return;
        }
        if (method === 'error' && !params.willRetry) emit('error', { message: params.error?.message || params.message || 'Codex reported an error' });
        else emit('provider', { name: method, ...publicDetails(params) });
      } catch (error) { fail(error); }
    });
    const abort = () => {
      if (threadId && turnId) rpc.request('turn/interrupt', { threadId, turnId }, 1500).catch(() => {});
      rejectDone(abortError());
      // Closing is the fallback if the provider cannot acknowledge interrupt.
      setTimeout(() => rpc.close().catch(() => {}), 1600).unref();
    };
    context.signal?.addEventListener('abort', abort, { once: true });
    try {
      throwIfAborted(context.signal);
      const overrides = { cwd: project.path, approvalPolicy: session.permissionMode === 'bypass' ? 'never' : 'on-request', approvalsReviewer: 'user',
        sandbox: session.permissionMode === 'bypass' ? 'danger-full-access' : 'workspace-write', ...(session.model ? { model: session.model } : {}) };
      const response = await abortable(rpc.request(threadId ? 'thread/resume' : 'thread/start', threadId ? { ...overrides, threadId, excludeTurns: true } : { ...overrides, ephemeral: false }), context.signal);
      threadId = response.thread?.id;
      if (!threadId) throw new Error('Codex did not return a thread ID');
      ownedThreads.add(threadId); context.setProviderSessionId(threadId);
      emit('provider', { name: 'configuration', model: response.model, effort: response.reasoningEffort, threadId, approvalPolicy: response.approvalPolicy, sandbox: publicDetails(response.sandbox) });
      const attachments = context.attachments || [];
      const input = [{ type: 'text', text: attachmentPrompt(context.prompt, attachments), text_elements: [] },
        ...attachments.filter(a => a.mime?.startsWith('image/')).map(a => ({ type: 'localImage', path: a.path }))];
      started = true;
      const turn = await abortable(rpc.request('turn/start', { threadId, input, ...(session.model ? { model: session.model } : {}), ...(session.effort ? { effort: session.effort } : {}) }), context.signal);
      turnId = turn.turn?.id;
      await abortable(done, context.signal);
    } finally {
      context.signal?.removeEventListener('abort', abort);
      await disconnect(rpc);
      const path = threadId && counterPath(threadId);
      if (path && counters.size) {
        try {
          await mkdir(join(config.dataDir, 'provider-state'), { recursive: true, mode: 0o700 });
          const temporary = `${path}.${randomUUID()}.tmp`;
          await writeFile(temporary, JSON.stringify([...counters]), { mode: 0o600 });
          await rename(temporary, path);
        } catch (error) { emit('provider', { name: 'usage_baseline_warning', message: `Unable to persist provider usage counters: ${error.message}` }); }
      }
    }
  }
  async function update() {
    if (!config.allowProviderUpdates) throw statusError('Provider updates are disabled in Orion configuration', 403);
    if (connections.size || updating) throw statusError('Codex is busy', 409);
    updating = true;
    try { const result = await runCommand(bin, ['update'], { timeout: 180_000 }); cached = null; return { provider: 'codex', output: result.stdout, ...(result.stderr ? { warning: result.stderr } : {}) }; }
    finally { updating = false; }
  }
  return { id: 'codex', name: 'Codex', inspect, run, update, async close() { await Promise.all([...connections].map(disconnect)); } };
}
