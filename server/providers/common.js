import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const execFileAsync = promisify(execFile);
export const abortError = () => new DOMException('Provider run cancelled', 'AbortError');
export const number = value => Number.isFinite(value) ? Math.max(0, value) : 0;
export function providerEnvironment() {
  const environment = { ...process.env, DISABLE_AUTOUPDATER: '1' };
  for (const key of Object.keys(environment)) if (key.startsWith('ORION_') || key === 'CLAUDECODE') delete environment[key];
  for (const key of ['CODEX_SESSION_ID', 'CODEX_THREAD_ID', 'CODEX_TOOL_CALL_ID', 'CODEX_INTERNAL_ORIGINATOR_OVERRIDE']) delete environment[key];
  return environment;
}
export function throwIfAborted(signal) { if (signal?.aborted) throw abortError(); }
export function serializedInput(context) {
  let tail = Promise.resolve();
  return { ...context, requestInput(request) {
    const answer = tail.then(() => { throwIfAborted(context.signal); return abortable(context.requestInput(request), context.signal); });
    tail = answer.catch(() => {});
    return answer;
  } };
}
export function abortable(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const abort = () => reject(abortError());
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
export async function command(bin, args, options = {}) {
  const { stdout, stderr } = await execFileAsync(bin, args, {
    timeout: 20_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true, env: providerEnvironment(), ...options,
  });
  return { stdout: stdout.trim(), stderr: stderr.trim() };
}
export function versionOf(text) { return text.match(/\b\d+\.\d+\.\d+(?:-[\w.-]+)?\b/)?.[0] || text; }
export function newerVersion(latest, current) {
  if (!latest || !current) return false;
  const left = latest.replace(/^v/, '').split('.').map(Number);
  const right = current.replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) { if (left[i] !== right[i]) return left[i] > right[i]; }
  return false;
}
export async function latestVersion(packageName) {
  const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(packageName)}/latest`, {
    signal: AbortSignal.timeout(8_000), headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`Version registry returned ${response.status}`);
  return (await response.json()).version || null;
}
export async function inspectionDirectory(config) {
  const directory = join(config.dataDir || join(tmpdir(), 'orion'), 'provider-inspection');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  return directory;
}
export function attachmentPrompt(prompt, attachments = []) {
  if (!attachments.length) return prompt;
  return `${prompt || ''}\n\nThe user attached these local files. Read them as needed:\n${attachments.map(a => `${JSON.stringify(a.name)}: ${JSON.stringify(a.path)}`).join('\n')}`;
}
// Raw protocol events are useful for diagnosis, but private model reasoning and
// credential-shaped fields never belong in the persisted browser transcript.
export function publicDetails(value, depth = 0) {
  if (depth > 16) return '[depth limit]';
  if (typeof value === 'string') return value.length > 200_000 ? `${value.slice(0, 200_000)}\n[truncated]` : value;
  if (!value || typeof value !== 'object') return value;
  if (['thinking', 'redacted_thinking', 'reasoning', 'thinking_delta', 'signature_delta'].includes(value.type)) {
    return { type: value.type, ...(value.id ? { id: value.id } : {}), status: 'working' };
  }
  if (Array.isArray(value)) return value.slice(0, 2000).map(v => publicDetails(v, depth + 1));
  return Object.fromEntries(Object.entries(value).filter(([key]) => !/^(authorization|api_?key|access_?token|refresh_?token|id_?token|password|secret|signature|thinking)$/i.test(key)).map(([key, val]) => [key, publicDetails(val, depth + 1)]));
}
export function statusError(message, statusCode = 400) { return Object.assign(new Error(message), { statusCode, status: statusCode }); }
