import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';

const tables = new Set(['projects', 'sessions', 'queues', 'jobs', 'runs', 'attachments', 'preferences', 'revoked_tokens']);
export const now = () => new Date().toISOString();

export class Store extends EventEmitter {
  constructor(dataDir) {
    super();
    this.setMaxListeners(0);
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    chmodSync(dataDir, 0o700);
    this.db = new DatabaseSync(path.join(dataDir, 'orion.sqlite'));
    chmodSync(path.join(dataDir, 'orion.sqlite'), 0o600);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    this.db.exec(`CREATE TABLE IF NOT EXISTS records (kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(kind,id));
      CREATE INDEX IF NOT EXISTS records_kind ON records(kind);
      CREATE UNIQUE INDEX IF NOT EXISTS project_path ON records(json_extract(data,'$.path')) WHERE kind='projects';
      CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS session_events ON events(session_id,id);
      PRAGMA user_version=1;`);
  }
  check(kind) { if (!tables.has(kind)) throw new Error('Unknown record kind'); }
  // Synchronous writes only. Observers can read the entire change once it commits.
  transaction(write) {
    const changes = [];
    this.db.exec('BEGIN IMMEDIATE');
    this.pendingChanges = changes;
    try {
      write();
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    } finally {
      this.pendingChanges = null;
    }
    for (const change of changes) this.emit('change', change);
  }
  changed(change) {
    if (this.pendingChanges) this.pendingChanges.push(change);
    else this.emit('change', change);
  }
  get(kind, id) {
    this.check(kind);
    const row = this.db.prepare('SELECT data FROM records WHERE kind=? AND id=?').get(kind, id);
    return row ? JSON.parse(row.data) : null;
  }
  all(kind) {
    this.check(kind);
    return this.db.prepare('SELECT data FROM records WHERE kind=? ORDER BY rowid DESC').all(kind).map(r => JSON.parse(r.data));
  }
  put(kind, item) {
    this.check(kind);
    this.db.prepare('INSERT INTO records(kind,id,data) VALUES (?,?,?) ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data').run(kind, item.id, JSON.stringify(item));
    this.changed({ entity: kind === 'preferences' ? 'preferences' : kind.slice(0, -1), id: item.id });
    return item;
  }
  patch(kind, id, patch) {
    const value = this.get(kind, id);
    if (!value) return null;
    return this.put(kind, { ...value, ...patch, updatedAt: now() });
  }
  delete(kind, id) {
    this.check(kind);
    if (kind === 'sessions') return this.deleteSession(id);
    this.db.prepare('DELETE FROM records WHERE kind=? AND id=?').run(kind, id);
    this.changed({ entity: kind.slice(0, -1), id, deleted: true });
  }
  deleteSession(id) {
    // Only remove Orion records. Keep uploaded files and completed job output.
    this.transaction(() => {
      const attachments = this.db.prepare(`DELETE FROM records
        WHERE kind='attachments' AND json_extract(data,'$.sessionId')=? RETURNING id`).all(id);
      const runs = this.db.prepare(`UPDATE records SET data=json_set(data,'$.sessionId',NULL)
        WHERE kind='runs' AND json_extract(data,'$.sessionId')=? RETURNING id`).all(id);
      this.db.prepare('DELETE FROM events WHERE session_id=?').run(id);
      this.db.prepare("DELETE FROM records WHERE kind IN ('sessions','queues') AND id=?").run(id);
      for (const attachment of attachments) this.changed({ entity: 'attachment', id: attachment.id, deleted: true });
      for (const run of runs) this.changed({ entity: 'run', id: run.id });
      this.changed({ entity: 'session', id, deleted: true });
    });
  }
  event(sessionId, type, data) {
    const createdAt = now();
    const result = this.db.prepare('INSERT INTO events(session_id,type,data,created_at) VALUES (?,?,?,?)').run(sessionId, type, JSON.stringify(data), createdAt);
    const event = { id: Number(result.lastInsertRowid), sessionId, type, data, createdAt };
    this.changed({ entity: 'event', id: event.id, sessionId });
    return event;
  }
  events(sessionId, after = 0, limit = 500) {
    return this.db.prepare('SELECT * FROM events WHERE session_id=? AND id>? ORDER BY id LIMIT ?').all(sessionId, after, limit)
      .map(r => ({ id: r.id, sessionId: r.session_id, type: r.type, data: JSON.parse(r.data), createdAt: r.created_at }));
  }
  recover() {
    for (const session of this.all('sessions')) {
      if (['running', 'needs_input'].includes(session.status)) {
        this.patch('sessions', session.id, { status: 'interrupted', pendingInput: null, error: 'Server restarted during execution. Send another message to resume.' });
        this.event(session.id, 'status', { status: 'interrupted', reason: 'server_restart' });
      }
    }
    for (const run of this.all('runs')) {
      if (['running', 'needs_input'].includes(run.status)) this.patch('runs', run.id, { status: 'interrupted', finishedAt: now(), error: 'Server restarted; run was not replayed.' });
    }
  }
  close() { this.db.close(); }
}
