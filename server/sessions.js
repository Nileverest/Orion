import { randomUUID } from 'node:crypto';
import { now } from './store.js';
import { fail } from './files.js';

export const busyStatuses = ['running', 'needs_input'];
const publicAttachment = ({ path, ...file }) => file;

export class SessionManager {
  constructor(store, providers) {
    this.store = store;
    this.providers = providers;
    this.active = new Map();
    this.updating = new Set();
    this.closing = false;
  }
  create(input) {
    if (!this.store.get('projects', input.projectId)) fail(404, 'Project not found');
    if (!this.providers.has(input.provider)) fail(400, 'Unknown provider');
    const session = {
      id: randomUUID(), projectId: input.projectId, title: input.title || 'New session', provider: input.provider,
      model: input.model || '', effort: input.effort || '', permissionMode: input.permissionMode ?? 'bypass',
      status: 'idle', providerSessionId: null, createdAt: now(), updatedAt: now(),
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 }, pendingInput: null,
    };
    return this.store.put('sessions', session);
  }
  session(id) {
    const session = this.store.get('sessions', id);
    if (!session) fail(404, 'Session not found');
    return session;
  }
  attachments(id, attachmentIds) {
    return attachmentIds.map(attachmentId => {
      const file = this.store.get('attachments', attachmentId);
      if (!file || file.sessionId !== id) fail(400, 'Attachment does not belong to this session');
      return file;
    });
  }
  queued(id) {
    return this.store.get('queues', id)?.messages || [];
  }
  detail(id) {
    const session = this.session(id);
    const queuedMessages = this.queued(id);
    return { ...session, queuedMessages, queuePaused: queuedMessages.length > 0 && !this.active.get(id)?.drainQueue };
  }
  saveQueue(id, messages) {
    if (messages.length) this.store.put('queues', { id, messages });
    else this.store.delete('queues', id);
  }
  enqueue(id, { text, attachmentIds }) {
    this.session(id);
    const run = this.active.get(id);
    if (!run || run.finishStatus) fail(409, 'The turn has ended or is stopping. Your draft is still available.');
    const messages = this.queued(id);
    const attachments = this.attachments(id, attachmentIds).map(publicAttachment);
    const message = { id: randomUUID(), text, attachments, createdAt: now(), revision: 1 };
    // A stopped or interrupted queue stays paused across unrelated manual turns.
    if (!messages.length) run.drainQueue = true;
    this.saveQueue(id, [...messages, message]);
    return message;
  }
  findQueued(id, messageId) {
    this.session(id);
    const messages = this.queued(id);
    const index = messages.findIndex(message => message.id === messageId);
    if (index < 0) fail(409, 'This message is no longer queued.');
    return { messages, index };
  }
  editQueued(id, messageId, input) {
    const { messages, index } = this.findQueued(id, messageId);
    const message = messages[index];
    if (input.revision !== message.revision) fail(409, 'This message changed in another tab. Reopen it to edit the latest version.');
    const attachments = this.attachments(id, input.attachmentIds).map(publicAttachment);
    messages[index] = { ...message, text: input.text, attachments, revision: message.revision + 1 };
    this.saveQueue(id, messages);
    return messages[index];
  }
  deleteQueued(id, messageId) {
    const { messages, index } = this.findQueued(id, messageId);
    messages.splice(index, 1);
    this.saveQueue(id, messages);
  }
  resumeQueue(id, messageId) {
    this.session(id);
    const messages = this.queued(id);
    if (messages[0]?.id !== messageId) fail(409, 'The queue has changed. Review it before resuming.');
    const run = this.active.get(id);
    if (run) {
      if (run.finishStatus || run.drainQueue) fail(409, 'The queue cannot be resumed right now.');
      run.drainQueue = true;
      this.store.emit('change', { entity: 'queue', id });
    } else {
      this.startQueued(id, messages);
    }
  }
  startQueued(id, [next, ...remaining]) {
    if (next) this.start(id, next.text, next.attachments.map(file => file.id), remaining);
  }
  start(id, text, attachmentIds = [], remainingQueue = null) {
    const session = this.session(id);
    if (this.active.has(id)) fail(409, 'Session is already running');
    if (this.updating.has(session.provider)) fail(409, 'Provider update is in progress');
    const provider = this.providers.get(session.provider);
    if (!provider) fail(400, 'Provider is unavailable');
    const project = this.store.get('projects', session.projectId);
    if (!project) fail(404, 'Project not found');
    const attachments = this.attachments(id, attachmentIds);
    const controller = new AbortController();
    const run = { controller, pending: new Map(), finishStatus: null, promise: null, drainQueue: remainingQueue !== null };
    this.active.set(id, run);
    try {
      this.store.transaction(() => {
        if (remainingQueue !== null) this.saveQueue(id, remainingQueue);
        this.store.patch('sessions', id, { status: 'running', pendingInput: null, error: null, ...(session.title === 'New session' ? { title: text.slice(0, 72) || 'Attached files' } : {}) });
        this.store.event(id, 'message', { role: 'user', text, attachments: attachments.map(publicAttachment) });
        this.store.event(id, 'status', { status: 'running' });
      });
    } catch (error) {
      this.active.delete(id);
      throw error;
    }
    const emit = (type, data) => {
      if (controller.signal.aborted) return;
      if (type === 'usage') {
        const old = this.store.get('sessions', id).usage;
        const usage = Object.fromEntries(['inputTokens', 'outputTokens', 'costUsd'].map(key => [key, (old[key] || 0) + Math.max(0, Number(data[key]) || 0)]));
        this.store.patch('sessions', id, { usage });
      }
      this.store.event(id, type, data);
    };
    const requestInput = input => new Promise((resolve, reject) => {
      if (controller.signal.aborted) return reject(new Error('Session stopped'));
      const request = { ...input, id: input.id || randomUUID() };
      const abort = () => { run.pending.delete(request.id); reject(new Error('Session stopped')); };
      controller.signal.addEventListener('abort', abort, { once: true });
      run.pending.set(request.id, { resolve: answer => {
        controller.signal.removeEventListener('abort', abort); resolve(answer);
      }, request });
      this.store.patch('sessions', id, { status: 'needs_input', pendingInput: request });
      this.store.event(id, 'input_request', request);
      this.store.event(id, 'status', { status: 'needs_input' });
    });
    run.promise = Promise.resolve().then(async () => {
      try {
        await provider.run({ session, project, prompt: text, attachments, signal: controller.signal, emit, requestInput,
          setProviderSessionId: providerSessionId => this.store.patch('sessions', id, { providerSessionId }),
        });
        if (run.pending.size && !controller.signal.aborted) throw new Error('Provider exited while waiting for input');
        const status = run.finishStatus || 'finished';
        this.store.patch('sessions', id, { status, pendingInput: null });
        this.store.event(id, 'status', { status });
      } catch (error) {
        const status = run.finishStatus || (controller.signal.aborted ? 'cancelled' : 'failed');
        this.store.patch('sessions', id, { status, pendingInput: null, error: status === 'failed' ? error.message : null });
        if (status === 'failed') this.store.event(id, 'error', { message: error.message });
        this.store.event(id, 'status', { status });
      } finally {
        controller.abort();
        this.active.delete(id);
      }
      return this.store.get('sessions', id);
    });
    // Keep the original turn's result separate from any follow-ups (including for jobs).
    run.promise.then(finished => {
      if (this.closing || !run.drainQueue || finished.status !== 'finished') return;
      try { this.startQueued(id, this.queued(id)); }
      catch {
        this.store.patch('sessions', id, { error: 'Could not start the next message. Review the queue and resume when ready.' });
      }
    });
    return run.promise;
  }
  answer(id, input) {
    const run = this.active.get(id);
    const pending = run?.pending.get(input.requestId);
    if (!pending) fail(409, 'Input request is no longer pending');
    const request = pending.request;
    if (request.kind === 'permission' && !['allow', 'deny'].includes(input.decision)) fail(400, 'Choose allow or deny');
    if (request.kind === 'question') {
      if (!input.text?.trim()) for (const question of request.questions || []) {
        const answer = input.answers?.[question.id];
        if (!(typeof answer === 'string' && answer.trim()) && !(Array.isArray(answer) && answer.length && answer.every(x => typeof x === 'string' && x.trim()))) fail(400, `Answer the question: ${question.question}`);
      }
    }
    run.pending.delete(input.requestId);
    this.store.event(id, 'input_response', input);
    const nextPending = run.pending.values().next().value?.request;
    this.store.patch('sessions', id, { status: nextPending ? 'needs_input' : 'running', pendingInput: nextPending || null });
    this.store.event(id, 'status', { status: nextPending ? 'needs_input' : 'running' });
    pending.resolve(input);
  }
  async stop(id, status = 'cancelled') {
    const run = this.active.get(id);
    if (!run) return this.store.get('sessions', id);
    run.finishStatus = status;
    run.controller.abort();
    return run.promise;
  }
  async close() {
    await Promise.all([...this.active.keys()].map(id => this.stop(id, 'interrupted')));
    await Promise.allSettled([...this.providers.values()].map(p => p.close?.()));
  }
}
