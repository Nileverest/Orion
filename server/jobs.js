import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { CronExpressionParser } from 'cron-parser';
import { fail } from './files.js';
import { now } from './store.js';

export function nextOccurrence(cron, timezone, currentDate = new Date()) {
  if (cron.trim().split(/\s+/).length !== 5) fail(400, 'Use a five-field cron expression (minute hour day month weekday)');
  try { return CronExpressionParser.parse(cron, { tz: timezone, currentDate }).next().toISOString(); }
  catch { fail(400, 'Invalid cron expression or IANA timezone'); }
}
export function childEnvironment() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('ORION_')));
}
export class JobManager {
  constructor(store, sessions) {
    this.store = store; this.sessions = sessions; this.active = new Map(); this.ticking = false;
    for (const job of store.all('jobs')) {
      // Do not replay commands missed while the service was down.
      if (job.enabled && (!job.nextRunAt || job.nextRunAt <= now())) store.patch('jobs', job.id, { nextRunAt: nextOccurrence(job.cron, job.timezone) });
    }
  }
  startScheduler() {
    this.timer = setInterval(() => this.tick(), 1000); this.timer.unref();
  }
  tick(at = new Date()) {
    if (this.ticking) return;
    this.ticking = true;
    try {
      for (const job of this.store.all('jobs')) {
        if (!job.enabled || !job.nextRunAt || job.nextRunAt > at.toISOString()) continue;
        this.store.patch('jobs', job.id, { nextRunAt: nextOccurrence(job.cron, job.timezone, at) });
        if (![...this.active.values()].some(run => run.jobId === job.id)) {
          try { this.launch(job.id); }
          catch (error) {
            this.store.put('runs', { id: randomUUID(), jobId: job.id, status: 'failed', startedAt: now(), finishedAt: now(), output: '', error: error.message });
          }
        }
      }
    } finally { this.ticking = false; }
  }
  validate(input) {
    if (!this.store.get('projects', input.projectId)) fail(400, 'Job project not found');
    nextOccurrence(input.cron, input.timezone);
    if (input.kind === 'program' && (!input.command?.length || !input.command[0].trim())) fail(400, 'Program command must be a nonempty argv array');
    if (input.kind === 'agent' && (!input.prompt?.trim() || !this.sessions.providers.has(input.provider))) fail(400, 'Agent jobs require a prompt and available provider');
  }
  create(input) {
    this.validate(input);
    return this.store.put('jobs', { ...input, id: randomUUID(), createdAt: now(), nextRunAt: input.enabled ? nextOccurrence(input.cron, input.timezone) : null });
  }
  update(id, input) {
    const existing = this.store.get('jobs', id);
    if (!existing) fail(404, 'Job not found');
    const merged = { ...existing, ...input };
    this.validate(merged);
    return this.store.patch('jobs', id, { ...input, nextRunAt: merged.enabled ? nextOccurrence(merged.cron, merged.timezone) : null });
  }
  launch(id) {
    const job = this.store.get('jobs', id);
    if (!job) fail(404, 'Job not found');
    if ([...this.active.values()].some(run => run.jobId === id)) fail(409, 'This job already has an active run');
    this.validate(job);
    if (job.kind === 'agent' && this.sessions.updating.has(job.provider)) fail(409, 'Provider update is in progress');
    const run = { id: randomUUID(), jobId: id, status: 'running', startedAt: now(), finishedAt: null, sessionId: null, output: '', exitCode: null, error: null };
    this.store.put('runs', run);
    this.store.patch('jobs', id, { lastRunAt: run.startedAt });
    const control = { jobId: id, stop: null, promise: null, stopStatus: null };
    this.active.set(run.id, control);
    control.promise = this.execute(job, run, control).finally(() => this.active.delete(run.id));
    return this.store.get('runs', run.id);
  }
  async execute(job, run, control) {
    let timeout;
    let change;
    try {
      if (job.kind === 'agent') {
        const session = this.sessions.create({ ...job, permissionMode: job.permissionMode ?? 'default', title: `${job.name} · ${new Date().toLocaleString()}` });
        this.store.patch('runs', run.id, { sessionId: session.id });
        control.stop = status => this.sessions.stop(session.id, status);
        change = ({ entity, id }) => {
          if (entity !== 'session' || id !== session.id) return;
          const current = this.store.get('sessions', session.id);
          if (['running', 'needs_input'].includes(current.status)) this.store.patch('runs', run.id, { status: current.status });
        };
        this.store.on('change', change);
        const promise = this.sessions.start(session.id, job.prompt);
        timeout = setTimeout(() => { control.stopStatus = 'failed'; control.stop('cancelled'); }, job.timeoutSeconds * 1000);
        const finished = await promise;
        let after = 0;
        let output = '';
        for (;;) {
          const events = this.store.events(session.id, after, 1000);
          if (!events.length) break;
          for (const event of events) if (event.type === 'message' && event.data.role === 'assistant') output += event.data.text + '\n';
          after = events.at(-1).id;
        }
        this.store.patch('runs', run.id, { status: control.stopStatus || finished.status, finishedAt: now(), output: output.slice(-2 * 1024 * 1024), error: control.stopStatus === 'failed' ? 'Job timed out' : finished.error || null });
      } else {
        const project = this.store.get('projects', job.projectId);
        await new Promise(resolve => {
          const child = spawn(job.command[0], job.command.slice(1), { cwd: project.path, env: childEnvironment(), detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
          let output = '';
          let killTimer;
          let spawnError;
          const kill = signal => { if (child.pid) try { process.platform === 'win32' ? child.kill(signal) : process.kill(-child.pid, signal); } catch {} };
          control.stop = () => {
            if (!child.pid) return;
            kill('SIGTERM');
            killTimer = setTimeout(() => kill('SIGKILL'), 3000); killTimer.unref();
          };
          const append = chunk => {
            output += chunk.toString('utf8');
            if (output.length > 2 * 1024 * 1024) output = '[Earlier output truncated; keeping latest 2 MiB]\n' + output.slice(-2 * 1024 * 1024);
            this.store.patch('runs', run.id, { output });
          };
          child.stdout.on('data', append); child.stderr.on('data', append);
          child.on('error', error => { spawnError = error.message; });
          timeout = setTimeout(() => { control.stopStatus = 'failed'; control.stop(); }, job.timeoutSeconds * 1000);
          child.on('close', (code, signal) => {
            // A leader may exit on TERM while a descendant ignores it and has
            // closed its stdio. Finish terminating our entire process group.
            if (control.stopStatus) kill('SIGKILL');
            clearTimeout(killTimer);
            this.store.patch('runs', run.id, { status: control.stopStatus || (code === 0 ? 'finished' : 'failed'), finishedAt: now(), exitCode: code, output,
              error: control.stopStatus === 'failed' ? 'Job timed out' : spawnError || (code !== 0 && !control.stopStatus ? `Process exited with ${code ?? signal}` : null),
            }); resolve();
          });
        });
      }
    } catch (error) {
      this.store.patch('runs', run.id, { status: control.stopStatus || 'failed', finishedAt: now(), error: error.message });
    } finally { clearTimeout(timeout); if (change) this.store.off('change', change); }
  }
  async stop(id, status = 'cancelled') {
    const control = this.active.get(id);
    if (!control) return this.store.get('runs', id);
    control.stopStatus = status; await control.stop?.(status); await control.promise;
    return this.store.get('runs', id);
  }
  async close() { clearInterval(this.timer); await Promise.all([...this.active.keys()].map(id => this.stop(id, 'interrupted'))); }
}
