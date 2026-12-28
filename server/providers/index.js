import { createClaudeProvider } from './claude.js';
import { createCodexProvider } from './codex.js';

/** New providers implement this same inspect/run/update/close adapter surface. */
export function createProviders(config = {}) {
  return new Map([
    ['claude', createClaudeProvider(config)],
    ['codex', createCodexProvider(config)],
  ]);
}
