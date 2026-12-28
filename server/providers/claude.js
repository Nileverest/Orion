import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { abortable, attachmentPrompt, command, inspectionDirectory, latestVersion, newerVersion, number, providerEnvironment, publicDetails, serializedInput, statusError, throwIfAborted, versionOf } from './common.js';

export function claudeUsage(result, previous = {}, resumed = false) {
  const rows = Object.values(result.modelUsage || {});
  // modelUsage includes subagents and caches and is cumulative on current CLIs.
  // The legacy `usage` object is main-loop-only and per-turn.
  const inputTokens = rows.length ? rows.reduce((sum, row) => sum + number(row.inputTokens) + number(row.cacheReadInputTokens) + number(row.cacheCreationInputTokens), 0)
    : number(result.usage?.input_tokens) + number(result.usage?.cache_read_input_tokens) + number(result.usage?.cache_creation_input_tokens);
  const outputTokens = rows.length ? rows.reduce((sum, row) => sum + number(row.outputTokens), 0) : number(result.usage?.output_tokens);
  const current = { inputTokens, outputTokens, costUsd: number(result.total_cost_usd) };
  if (!resumed) return current;
  return Object.fromEntries(Object.entries(current).map(([key, value]) => {
    const cumulative = key === 'costUsd' || rows.length > 0;
    const baseline = number(previous[key]);
    return [key, cumulative && value >= baseline ? value - baseline : value];
  }));
}

export function claudeQuota(report) {
  const windows = [];
  for (const [name, value] of Object.entries(report?.rate_limits || {})) {
    for (const row of Array.isArray(value) ? value : [value]) if (row && typeof row.utilization === 'number') {
      windows.push({ name: row.display_name || name.replaceAll('_', ' '), usedPercent: row.utilization, ...(row.resets_at ? { resetsAt: row.resets_at } : {}) });
    }
  }
  return { supported: Boolean(report?.rate_limits_available && windows.length), ...(windows.length ? { windows } : {}),
    message: windows.length ? 'Subscription usage from an experimental Claude SDK endpoint; availability depends on account and CLI version.' : 'This Claude account does not expose subscription quota windows through the SDK.' };
}

export function createClaudeProvider(config = {}, dependencies = {}) {
  const bin = config.claudeBin || 'claude';
  const getSdk = dependencies.getSdk || (() => import('@anthropic-ai/claude-agent-sdk'));
  const runCommand = dependencies.command || command;
  const getLatest = dependencies.latestVersion || latestVersion;
  const active = new Set();
  let cached, inspecting, updatedAt = 0, updating = false;
  let quota = { supported: false, message: 'Claude quota is available only when the installed SDK and account expose subscription usage.' };
  const descriptor = { id: 'claude', name: 'Claude Code', installed: false, version: null, latestVersion: null, updateAvailable: false, models: [], quota,
    capabilities: { resume: true, effort: true, permissions: true, questions: true, subagents: true, backgroundTasks: true, usageCost: 'estimate', modelDiscovery: 'live SDK catalog', updates: Boolean(config.allowProviderUpdates) } };

  async function inspect({ refresh = false } = {}) {
    if (!refresh && cached && Date.now() - updatedAt < 300_000) return { ...cached, quota };
    if (inspecting) return inspecting;
    inspecting = (async () => {
      const result = { ...descriptor, quota };
      try { result.version = versionOf((await runCommand(bin, ['--version'])).stdout); result.installed = true; }
      catch (error) { result.error = `Claude Code unavailable: ${error.message}`; cached = result; updatedAt = Date.now(); return result; }
      const outcomes = await Promise.allSettled([
        getLatest('@anthropic-ai/claude-code'),
        (async () => {
          const sdk = await getSdk();
          const abortController = new AbortController();
          let release;
          const hold = new Promise(resolve => { release = resolve; });
          const prompt = (async function* () { await hold; })();
          const query = sdk.query({ prompt, options: { cwd: await inspectionDirectory(config), pathToClaudeCodeExecutable: bin, env: providerEnvironment(), abortController, settingSources: ['user'], persistSession: false } });
          const stop = () => { release(); abortController.abort(); query.close(); };
          active.add(stop);
          try {
            const models = await abortable(query.supportedModels(), AbortSignal.timeout(20_000));
            const readUsage = query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
            if (typeof readUsage === 'function') {
              try { quota = claudeQuota(await abortable(readUsage.call(query, { skipBehaviors: true }), AbortSignal.timeout(10_000))); }
              catch (error) { quota = { supported: false, message: `Claude quota unavailable: ${error.message}` }; }
            }
            return models.map(model => ({ id: model.value, name: model.displayName || model.value, description: model.description,
              efforts: model.supportedEffortLevels || [], ...(model.value === 'default' ? { isDefault: true } : {}), ...(model.resolvedModel ? { resolvedModel: model.resolvedModel } : {}) }));
          } finally { stop(); active.delete(stop); }
        })(),
      ]);
      if (outcomes[0].status === 'fulfilled') result.latestVersion = outcomes[0].value;
      else result.updateCheckError = outcomes[0].reason.message;
      if (outcomes[1].status === 'fulfilled') { result.models = outcomes[1].value; result.modelsUpdatedAt = new Date().toISOString(); }
      else { result.models = cached?.models || []; result.error = `Model discovery failed: ${outcomes[1].reason.message}`; }
      result.updateAvailable = newerVersion(result.latestVersion, result.version);
      cached = result; updatedAt = Date.now(); return { ...result, quota };
    })();
    try { return await inspecting; } finally { inspecting = null; }
  }

  async function run(context) {
    if (updating) throw statusError('Claude Code is updating', 409);
    throwIfAborted(context.signal);
    context = serializedInput(context);
    const { session, project, emit } = context;
    const resumed = Boolean(session.providerSessionId);
    const sdk = await getSdk();
    const abortController = new AbortController();
    const answered = new Map();
    const ask = async (toolName, input, options = {}) => {
      const signal = options.signal || context.signal;
      const key = options.toolUseID;
      if (key && answered.has(key)) return answered.get(key);
      const work = (async () => {
        if (toolName === 'AskUserQuestion') {
          const questions = (input.questions || []).map((q, index) => ({ id: String(index), question: q.question, options: q.options || [], multiSelect: Boolean(q.multiSelect) }));
          const response = await abortable(context.requestInput({ kind: 'question', title: 'Claude needs your input', questions, toolName, input: publicDetails(input) }), signal);
          const answers = Object.fromEntries((input.questions || []).map((q, index) => {
            const value = response.answers?.[String(index)] ?? response.answers?.[q.question] ?? response.text ?? '';
            return [q.question, Array.isArray(value) ? value.join(', ') : String(value)];
          }));
          return { behavior: 'allow', updatedInput: { ...input, answers, ...(response.text ? { response: response.text } : {}) } };
        }
        if (session.permissionMode === 'bypass') return { behavior: 'allow', updatedInput: input };
        const response = await abortable(context.requestInput({ kind: 'permission', title: `Allow ${toolName}?`, toolName, input: publicDetails(input) }), signal);
        return response.decision === 'allow' ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: response.text || 'The user declined this action.' };
      })();
      if (key) answered.set(key, work);
      return work;
    };
    let releaseInput;
    const inputDone = new Promise(resolve => { releaseInput = resolve; });
    const userPrompt = attachmentPrompt(context.prompt, context.attachments);
    const input = (async function* () {
      yield { type: 'user', message: { role: 'user', content: userPrompt }, parent_tool_use_id: null, session_id: session.providerSessionId || '', uuid: randomUUID() };
      await inputDone;
    })();
    const options = { cwd: project.path, pathToClaudeCodeExecutable: bin, env: providerEnvironment(), abortController,
      settingSources: ['user', 'project', 'local'], systemPrompt: { type: 'preset', preset: 'claude_code' },
      permissionMode: session.permissionMode === 'bypass' ? 'bypassPermissions' : 'default',
      allowDangerouslySkipPermissions: session.permissionMode === 'bypass', ...(session.permissionMode === 'bypass' ? {} : { canUseTool: ask }),
      onElicitation: async (request, elicitationOptions) => {
        const signal = elicitationOptions?.signal || context.signal;
        if (request.mode === 'url') {
          const response = await abortable(context.requestInput({ kind: 'permission', title: request.message || 'MCP service needs your input', toolName: request.serverName, input: { url: request.url } }), signal);
          return { action: response.decision === 'allow' ? 'accept' : 'decline' };
        }
        const properties = request.requestedSchema?.properties || {};
        const questions = Object.entries(properties).map(([id, schema]) => ({ id, question: schema.title || schema.description || id,
          options: (schema.enum || (schema.type === 'boolean' ? ['true', 'false'] : [])).map(label => ({ label: String(label) })), multiSelect: schema.type === 'array' }));
        const response = await abortable(context.requestInput({ kind: 'question', title: request.message || 'MCP service needs your input', questions }), signal);
        return { action: 'accept', content: Object.fromEntries(questions.map(q => {
          const schema = properties[q.id], value = response.answers?.[q.id] ?? response.text ?? '';
          return [q.id, schema.type === 'boolean' ? value === 'true' : ['number', 'integer'].includes(schema.type) ? Number(value) : value];
        })) };
      },
      includePartialMessages: false, agentProgressSummaries: true,
      ...(session.providerSessionId ? { resume: session.providerSessionId } : {}),
      ...(session.model ? { model: session.model } : {}), ...(session.effort ? { effort: session.effort } : {}),
      ...(context.attachments?.length ? { additionalDirectories: [...new Set(context.attachments.map(a => dirname(a.path)))] } : {}),
      hooks: { PreToolUse: [{ matcher: 'AskUserQuestion', timeout: 86400, onFailure: 'block', hooks: [async (hook, toolUseId, hookContext) => {
        const decision = await ask('AskUserQuestion', hook.tool_input, { toolUseID: toolUseId || hook.tool_use_id, signal: hookContext.signal });
        return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: decision.updatedInput } };
      }] }] },
    };
    let query, result, lastText, idleTimer;
    const tools = new Map(), background = new Set();
    const seen = new Set();
    const stop = () => { releaseInput(); abortController.abort(); query?.close(); };
    active.add(stop);
    context.signal?.addEventListener('abort', stop, { once: true });
    try {
      throwIfAborted(context.signal);
      query = sdk.query({ prompt: input, options });
      for await (const message of query) {
        throwIfAborted(context.signal);
        if (message.session_id && ((message.type === 'system' && message.subtype === 'init') || (message.type === 'result' && !message.parent_tool_use_id))) context.setProviderSessionId(message.session_id);
        if (message.uuid && seen.has(message.uuid)) continue;
        if (message.uuid) seen.add(message.uuid);
        if (message.type === 'assistant') {
          const text = (message.message?.content || []).filter(block => block.type === 'text').map(block => block.text).join('\n');
          if (text) {
            if (message.parent_tool_use_id) emit('activity', { name: 'Subagent message', status: 'completed', text, parentId: message.parent_tool_use_id });
            else { lastText = text; emit('message', { role: 'assistant', text }); }
          }
          for (const block of message.message?.content || []) if (block.type === 'tool_use') {
            tools.set(block.id, block.name);
            emit('tool', { id: block.id, name: block.name, status: 'running', input: publicDetails(block.input), parentId: message.parent_tool_use_id || undefined });
          }
        } else if (message.type === 'user') {
          for (const block of Array.isArray(message.message?.content) ? message.message.content : []) if (block.type === 'tool_result') {
            emit('tool', { id: block.tool_use_id, name: tools.get(block.tool_use_id) || 'Tool', status: block.is_error ? 'failed' : 'completed', output: publicDetails(block.content), parentId: message.parent_tool_use_id || undefined });
          }
        } else if (message.type === 'tool_progress') {
          emit('tool', { id: message.tool_use_id, name: message.tool_name, status: 'running', parentId: message.parent_tool_use_id, elapsedSeconds: message.elapsed_time_seconds, taskId: message.task_id });
        } else if (message.type === 'rate_limit_event') {
          const info = message.rate_limit_info;
          if (typeof info?.utilization === 'number') {
            const name = info.rateLimitType || 'subscription';
            const window = { name, usedPercent: info.utilization * 100, ...(info.resetsAt ? { resetsAt: new Date(info.resetsAt * 1000).toISOString() } : {}) };
            quota = { supported: true, windows: [...(quota.windows || []).filter(w => w.name !== name), window], message: 'Partial live subscription windows reported by Claude Code; refresh does not poll billing.' };
          }
          emit('provider', { name: 'rate_limit', ...publicDetails(message) });
        } else if (message.type === 'result') {
          result = message;
          if (message.result && message.result !== lastText) { lastText = message.result; emit('message', { role: 'assistant', text: message.result }); }
          emit('provider', { name: 'result', ...publicDetails(message) });
          if (!background.size || message.is_error) releaseInput();
        } else {
          if (message.subtype === 'background_tasks_changed') {
            background.clear();
            for (const task of message.tasks || []) if (!task.ambient) background.add(task.task_id);
          } else if (message.subtype === 'task_started' && message.is_backgrounded && !message.ambient) background.add(message.task_id);
          else if (message.subtype === 'task_notification') background.delete(message.task_id);
          const activity = message.type === 'system' && /task_|background_|status|hook_|notification|retry|thinking_tokens/.test(message.subtype || '');
          emit(activity ? 'activity' : 'provider', { ...publicDetails(message), name: message.subtype || message.type,
            status: message.status || message.patch?.status || (message.subtype === 'task_notification' ? 'completed' : 'running'),
            text: message.summary || message.description || message.patch?.description,
            parentId: message.parent_task_id || message.tool_use_id, id: message.task_id || message.uuid });
          if (result && !background.size) {
            clearTimeout(idleTimer);
            // Let the runtime deliver a background task's follow-up turn first.
            idleTimer = setTimeout(releaseInput, 1500);
          }
        }
      }
      throwIfAborted(context.signal);
      if (!result) throw new Error('Claude Code ended without a result');
      emit('usage', claudeUsage(result, session.usage, resumed));
      if (result.is_error || result.subtype !== 'success') throw new Error(result.errors?.join('\n') || result.result || `Claude Code ${result.subtype}`);
    } finally {
      clearTimeout(idleTimer); releaseInput(); context.signal?.removeEventListener('abort', stop); query?.close(); active.delete(stop);
    }
  }
  async function update() {
    if (!config.allowProviderUpdates) throw statusError('Provider updates are disabled in Orion configuration', 403);
    if (active.size || updating) throw statusError('Claude Code is busy', 409);
    updating = true;
    try { const result = await runCommand(bin, ['update'], { timeout: 180_000 }); cached = null; return { provider: 'claude', output: result.stdout, ...(result.stderr ? { warning: result.stderr } : {}) }; }
    finally { updating = false; }
  }
  return { id: 'claude', name: 'Claude Code', inspect, run, update, async close() { for (const stop of active) stop(); active.clear(); } };
}
