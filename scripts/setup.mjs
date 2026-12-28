#!/usr/bin/env node
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync, chmodSync, renameSync, readlinkSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { canonicalPath } from '../server/paths.js';

export const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function assertNodeVersion() {
  if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Orion requires Node.js 24 or newer.');
}

export function expandPath(value, home = homedir(), root = repositoryRoot) {
  if (value === '~') return home;
  if (value.startsWith('~/')) return join(home, value.slice(2));
  return isAbsolute(value) ? resolve(value) : resolve(root, value);
}

export function loadEnvironment({ root = repositoryRoot, environment = process.env } = {}) {
  const file = join(root, '.env');
  return { ...(existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {}), ...environment };
}

export function selectedDataDirectory(environment, testMode, home = homedir(), root = repositoryRoot) {
  const production = canonicalPath(expandPath(environment.ORION_DATA_DIR || '~/.local/share/orion', home, root));
  const testing = canonicalPath(expandPath(environment.ORION_TEST_DATA_DIR || '~/.local/share/orion-test', home, root));
  if (production === testing) throw new Error('Production and test data directories must be different.');
  return testMode ? testing : production;
}

function envValue(value) {
  if (/[\r\n\0]/.test(value)) throw new Error('Environment values must fit on one line.');
  return JSON.stringify(value);
}

export function managedEnvironmentPath(root, home) {
  const identifier = createHash('sha256').update(canonicalPath(root)).digest('hex').slice(0, 24);
  return join(home, '.config/orion/env', `${identifier}.env`);
}

function assertPrivate(path, mode) {
  const info = statSync(path);
  if ((info.mode & 0o777) !== mode || (process.getuid && info.uid !== process.getuid())) {
    throw new Error(`Cannot enforce private permissions on ${path}. Choose storage that supports owner-only access.`);
  }
}

function supportsPrivateFiles(directory) {
  const probe = join(directory, `.orion-permission-check-${randomBytes(8).toString('hex')}`);
  try {
    writeFileSync(probe, '', { mode: 0o600, flag: 'wx' });
    chmodSync(probe, 0o600);
    assertPrivate(probe, 0o600);
    return true;
  } catch { return false; }
  finally { rmSync(probe, { force: true }); }
}

function writePrivateFile(file, content) {
  const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    writeFileSync(temporary, content, { mode: 0o600, flag: 'wx' });
    chmodSync(temporary, 0o600);
    assertPrivate(temporary, 0o600);
    renameSync(temporary, file);
  } finally { rmSync(temporary, { force: true }); }
}

export function setup({ root = repositoryRoot, home = homedir(), environment = process.env, canStorePrivateEnv = supportsPrivateFiles } = {}) {
  assertNodeVersion();
  const file = join(root, '.env');
  const managedFile = managedEnvironmentPath(root, home);
  const isSymlink = lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() || false;
  if (isSymlink && resolve(dirname(file), readlinkSync(file)) !== managedFile) throw new Error('Refusing to replace an unmanaged symlink at .env.');
  if (isSymlink && lstatSync(managedFile, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('The managed environment file must not be another symlink.');
  const original = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const existing = parseEnv(original);
  const defaults = {
    ORION_HOST: '127.0.0.1',
    ORION_TEST_HOST: '127.0.0.1',
    ORION_PORT: '3001',
    ORION_TEST_PORT: '3101',
    ORION_TEST_MODE: 'false',
    ORION_DATA_DIR: join(home, '.local/share/orion'),
    ORION_TEST_DATA_DIR: join(home, '.local/share/orion-test'),
    ORION_USERNAME: environment.USER === 'steven' ? 'steven' : 'admin',
    ORION_PASSWORD: randomBytes(24).toString('base64url'),
    ORION_API_KEY: randomBytes(32).toString('base64url'),
    ORION_COOKIE_SECRET: randomBytes(32).toString('base64url'),
    ORION_SECURE_COOKIE: 'false',
    ORION_CORS_ORIGINS: '*',
    ORION_ALLOW_PROVIDER_UPDATES: 'false',
    CLAUDE_CLI_PATH: join(home, '.local/bin/claude'),
    CODEX_CLI_PATH: join(home, '.local/bin/codex'),
    ORION_MAX_UPLOAD_MB: '25',
  };
  const additions = Object.entries(defaults)
    .filter(([key]) => !existing[key]?.trim())
    .map(([key, fallback]) => [key, environment[key]?.trim() ? environment[key] : fallback]);
  const values = { ...existing, ...Object.fromEntries(additions), ...environment };
  const directories = [selectedDataDirectory(values, false, home, root), selectedDataDirectory(values, true, home, root)];
  const content = additions.length
    ? `${original}${original && !original.endsWith('\n') ? '\n' : ''}${original ? '\n# Missing settings added by Orion setup.\n' : '# Private Orion configuration. Do not commit this file.\n'}${additions.map(([key, value]) => `${key}=${envValue(value)}`).join('\n')}\n`
    : original;
  const managed = isSymlink || !canStorePrivateEnv(root);
  const destination = managed ? managedFile : file;
  if (managed) {
    const privateDirectory = dirname(managedFile);
    mkdirSync(privateDirectory, { recursive: true, mode: 0o700 });
    chmodSync(privateDirectory, 0o700);
    assertPrivate(privateDirectory, 0o700);
    if (lstatSync(managedFile, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('The managed environment file must not be another symlink.');
  }
  if (additions.length || (managed && !isSymlink)) writePrivateFile(destination, content);
  chmodSync(destination, 0o600);
  assertPrivate(destination, 0o600);
  if (managed && !isSymlink) {
    const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      symlinkSync(managedFile, temporary);
      renameSync(temporary, file);
    } finally { rmSync(temporary, { force: true }); }
  }
  for (const directory of directories) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
    assertPrivate(directory, 0o700);
  }
  return { file, privateFile: destination, managed, changed: additions.length > 0 || (managed && !isSymlink), directories };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length > 2) throw new Error('Usage: node scripts/setup.mjs');
    const result = setup();
    console.log(result.changed ? 'Orion configuration is ready; private file permissions verified.' : 'Existing Orion configuration preserved; private file permissions verified.');
    if (result.managed) console.log(`.env links to private configuration at ${result.privateFile}.`);
    console.log('Open .env privately to obtain the login credentials and API key. Secrets are never printed by setup.');
    console.log('Test safely with npm run build && npm run start:test (default http://127.0.0.1:3101).');
  } catch (error) {
    console.error(`Setup failed: ${error.message}`);
    process.exitCode = 1;
  }
}
