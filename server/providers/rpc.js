import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { EventEmitter } from 'node:events';

/** Owned, private stdio connection; never connects to the user's shared daemon. */
export class CodexRpc extends EventEmitter {
  constructor(bin, { cwd, args = ['app-server'], env = process.env } = {}) {
    super();
    this.pending = new Map();
    this.sequence = 0;
    this.closed = false;
    this.stderr = '';
    this.child = spawn(bin, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
    this.lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    this.lines.on('line', line => {
      if (!line.trim()) return;
      let message;
      try { message = JSON.parse(line); } catch { this.fail(new Error('Codex emitted invalid JSON on its protocol stream')); return; }
      if (message.method) {
        this.emit(message.id === undefined ? 'notification' : 'request', message);
      } else if (this.pending.has(message.id)) {
        const pending = this.pending.get(message.id);
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) pending.reject(Object.assign(new Error(message.error.message || 'Codex protocol error'), { code: message.error.code }));
        else pending.resolve(message.result);
      }
    });
    this.child.stderr.on('data', chunk => { this.stderr = (this.stderr + chunk.toString()).slice(-12_000); });
    this.child.stdin.on('error', error => { if (!this.closed) this.fail(error); });
    this.child.once('error', error => this.fail(error));
    this.child.once('exit', (code, signal) => {
      if (!this.closed) this.fail(new Error(`Codex app-server exited unexpectedly (${signal || code})`));
      this.emit('exit', code);
    });
  }
  send(message) {
    if (this.failure) throw this.failure;
    if (this.closed || !this.child.stdin.writable) throw new Error('Codex connection is closed');
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }
  request(method, params = {}, timeout = 30_000) {
    if (this.failure) return Promise.reject(this.failure);
    if (this.closed) return Promise.reject(new Error('Codex connection is closed'));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Codex ${method} timed out`)); }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try { this.send({ id, method, params }); } catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }
  notify(method, params = {}) { this.send({ method, params }); }
  reply(id, result) { if (!this.closed) this.send({ id, result }); }
  reject(id, message) { if (!this.closed) this.send({ id, error: { code: -32601, message } }); }
  async initialize() {
    await this.request('initialize', { clientInfo: { name: 'orion', title: 'Orion', version: '0.1.0' }, capabilities: { experimentalApi: true, requestAttestation: false } });
    this.notify('initialized');
  }
  fail(error) {
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear();
    this.failure = error;
    this.emit('failure', error);
  }
  close() {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this.lines.close();
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error('Codex connection closed')); }
    this.pending.clear();
    const kill = signal => {
      try { if (process.platform !== 'win32' && this.child.pid) process.kill(-this.child.pid, signal); else this.child.kill(signal); } catch {}
    };
    this.child.stdin.end();
    kill('SIGTERM');
    this.closePromise = new Promise(resolve => {
      if (!this.child.pid || this.child.exitCode !== null || this.child.signalCode !== null) { kill('SIGKILL'); resolve(); return; }
      const finish = () => {
        // The app-server leader can exit before its detached tool descendants.
        // Keep ownership of the group until all remaining members are killed.
        kill('SIGKILL'); clearTimeout(timer); resolve();
      };
      const timer = setTimeout(finish, 1500);
      this.child.once('exit', finish);
    });
    return this.closePromise;
  }
}
