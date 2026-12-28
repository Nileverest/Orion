import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';

// Resolve symlinks even when the final data directory has not been created.
export function canonicalPath(value) {
  let ancestor = path.resolve(value);
  const remainder = [];
  while (!existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    remainder.unshift(path.basename(ancestor));
    ancestor = parent;
  }
  return path.join(realpathSync(ancestor), ...remainder);
}
