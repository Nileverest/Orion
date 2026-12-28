import path from 'node:path';
import os from 'node:os';
import dotenv from 'dotenv';
import { canonicalPath } from './paths.js';

export function loadConfig(env = process.env) {
  dotenv.config({ quiet: true, processEnv: env });
  const testMode = env.ORION_TEST_MODE === 'true';
  const expand = value => canonicalPath(path.resolve(value.replace(/^~(?=\/|$)/, os.homedir())));
  const number = (value, fallback, min, max) => {
    const n = Number(value || fallback);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`Invalid numeric configuration: ${value}`);
    return n;
  };
  const config = {
    host: (testMode ? env.ORION_TEST_HOST : env.ORION_HOST) || '127.0.0.1',
    port: number(testMode ? env.ORION_TEST_PORT : env.ORION_PORT, testMode ? 3101 : 3001, 1, 65535),
    dataDir: expand((testMode ? env.ORION_TEST_DATA_DIR : env.ORION_DATA_DIR) || `~/.local/share/orion${testMode ? '-test' : ''}`),
    username: env.ORION_USERNAME || 'steven', password: env.ORION_PASSWORD || '',
    apiKey: env.ORION_API_KEY || '', cookieSecret: env.ORION_COOKIE_SECRET || '',
    corsOrigins: (env.ORION_CORS_ORIGINS || '*').split(',').map(x => x.trim()).filter(Boolean),
    claudeBin: env.CLAUDE_CLI_PATH || 'claude', codexBin: env.CODEX_CLI_PATH || 'codex',
    allowProviderUpdates: env.ORION_ALLOW_PROVIDER_UPDATES === 'true',
    maxUploadBytes: number(env.ORION_MAX_UPLOAD_MB, 25, 1, 1024) * 1024 * 1024,
    testMode, secureCookie: env.ORION_SECURE_COOKIE === 'true',
    staticDir: path.resolve('dist'),
  };
  if (config.password.length < 12 || config.apiKey.length < 32 || config.cookieSecret.length < 32)
    throw new Error('Configure ORION_PASSWORD (12+ characters), ORION_API_KEY and ORION_COOKIE_SECRET (32+ characters) in .env. Run npm run setup.');
  if (testMode && config.dataDir === expand(env.ORION_DATA_DIR || '~/.local/share/orion'))
    throw new Error('Test data directory must differ from production.');
  if (testMode && config.port === number(env.ORION_PORT, 3001, 1, 65535))
    throw new Error('Test port must differ from production.');
  return config;
}
