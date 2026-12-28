import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';

export function fail(status, message) { const error = new Error(message); error.status = status; throw error; }
export async function projectPath(value) {
  if (!path.isAbsolute(value)) fail(400, 'Project path must be absolute');
  let canonical;
  try { canonical = await fs.realpath(value); } catch { fail(400, 'Project folder does not exist or cannot be accessed'); }
  if (!(await fs.stat(canonical)).isDirectory()) fail(400, 'Project path must be a directory');
  return canonical;
}
export async function containedPath(root, relative = '') {
  if (typeof relative !== 'string' || path.isAbsolute(relative) || relative.includes('\0')) fail(400, 'Invalid relative path');
  const joined = path.resolve(root, relative);
  if (path.relative(root, joined).split(path.sep)[0] === '..') fail(403, 'Path is outside the project');
  let canonical;
  try { canonical = await fs.realpath(joined); } catch { fail(404, 'File not found'); }
  if (path.relative(root, canonical).split(path.sep)[0] === '..') fail(403, 'Symbolic link points outside the project');
  return canonical;
}

async function descriptorPath(handle, root, original) {
  if (process.platform === 'linux') {
    // Check the actual opened inode, not just a pathname that a running agent
    // could have replaced with an intermediate symlink between resolve/open.
    const descriptor = `/proc/self/fd/${handle.fd}`;
    const opened = await fs.realpath(descriptor);
    if (path.relative(root, opened).split(path.sep)[0] === '..') fail(403, 'Opened file is outside the project');
    return descriptor;
  }
  const current = await containedPath(root, path.relative(root, original));
  const [opened, resolved] = await Promise.all([handle.stat(), fs.stat(current)]);
  if (opened.dev !== resolved.dev || opened.ino !== resolved.ino) fail(409, 'File changed while opening; retry');
  return current;
}

export async function listFiles(project, relative, cursor, limit) {
  const target = await containedPath(project.path, relative);
  if (!(await fs.stat(target)).isDirectory()) fail(400, 'Path is not a directory');
  const handle = await fs.open(target, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  let entries;
  try { entries = await fs.readdir(await descriptorPath(handle, project.path, target), { withFileTypes: true }); }
  finally { await handle.close(); }
  entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  const start = cursor ? Number(cursor) : 0;
  if (!Number.isSafeInteger(start) || start < 0) fail(400, 'Invalid cursor');
  return {
    path: relative,
    entries: entries.slice(start, start + limit).map(item => ({ name: item.name, path: path.join(relative, item.name), type: item.isSymbolicLink() ? 'symlink' : item.isDirectory() ? 'directory' : 'file', size: null })),
    nextCursor: start + limit < entries.length ? String(start + limit) : null,
  };
}
export async function previewFile(project, relative) {
  const target = await containedPath(project.path, relative);
  if (!(await fs.stat(target)).isFile()) fail(400, 'Path is not a regular file');
  const handle = await fs.open(target, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    if (!(await handle.stat()).isFile()) fail(400, 'Path is not a regular file');
    await descriptorPath(handle, project.path, target);
    const buffer = Buffer.alloc(256 * 1024 + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (buffer.subarray(0, bytesRead).includes(0)) fail(415, 'Binary files cannot be previewed as text');
    return { path: relative, content: buffer.subarray(0, Math.min(bytesRead, 256 * 1024)).toString('utf8'), truncated: bytesRead > 256 * 1024 };
  } finally { await handle.close(); }
}
