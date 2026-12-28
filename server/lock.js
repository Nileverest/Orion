import { mkdirSync, openSync, writeFileSync, readFileSync, closeSync, unlinkSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { canonicalPath } from './paths.js';

export function acquireDataLock(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(canonicalPath(directory), '.runtime.lock');
  const token = randomUUID();
  for (let attempt = 0; attempt < 3; attempt++) {
    let fd;
    try {
      fd = openSync(file, 'wx', 0o600);
      writeFileSync(fd, JSON.stringify({ pid: process.pid, token, startedAt: new Date().toISOString() }));
      closeSync(fd);
      return () => {
        try { if (JSON.parse(readFileSync(file, 'utf8')).token === token) unlinkSync(file); } catch {}
      };
    } catch (error) {
      if (fd !== undefined) try { closeSync(fd); } catch {}
      if (error.code !== 'EEXIST') throw error;
      let owner;
      try { owner = JSON.parse(readFileSync(file, 'utf8')); }
      catch {
        // Do not remove a file another process is still initializing.
        try { if (Date.now() - statSync(file).mtimeMs > 30000) { unlinkSync(file); continue; } } catch {}
        throw new Error('Orion data directory is locked or has an incomplete fresh lock. Retry in 30 seconds.');
      }
      try {
        process.kill(owner.pid, 0);
        throw new Error(`Orion data directory is already in use by PID ${owner.pid}. Use a separate test data directory.`);
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
        try { if (readFileSync(file, 'utf8') === JSON.stringify(owner)) unlinkSync(file); } catch {}
      }
    }
  }
  throw new Error('Could not acquire Orion data directory lock');
}
