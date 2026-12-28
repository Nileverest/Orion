import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseEnv } from 'node:util';
import { managedEnvironmentPath, repositoryRoot, selectedDataDirectory, setup } from '../scripts/setup.mjs';
import { createUnit, parseArguments } from '../scripts/service.mjs';
import { backupDatabase } from '../scripts/update.mjs';

function temporaryWorkspace(t) {
  const temporary = mkdtempSync(join(tmpdir(), 'orion-operations-test-'));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const root = join(temporary, 'repo with spaces');
  const home = join(temporary, 'home');
  mkdirSync(root);
  mkdirSync(home);
  return { temporary, root, home };
}

test('setup creates private credentials and preserves them on repeated setup', t => {
  const { root, home } = temporaryWorkspace(t);
  const result = setup({ root, home, environment: { USER: 'steven' } });
  const initial = readFileSync(result.file, 'utf8');
  const values = parseEnv(initial);
  assert.equal(result.changed, true);
  assert.equal(values.ORION_USERNAME, 'steven');
  for (const key of ['ORION_PASSWORD', 'ORION_API_KEY', 'ORION_COOKIE_SECRET']) {
    assert.ok(values[key].length >= 32, `${key} must have sufficient length`);
  }
  assert.equal(new Set([values.ORION_PASSWORD, values.ORION_API_KEY, values.ORION_COOKIE_SECRET]).size, 3);
  assert.equal(statSync(result.file).mode & 0o777, 0o600);
  for (const directory of result.directories) assert.equal(statSync(directory).mode & 0o777, 0o700);
  assert.equal(setup({ root, home, environment: { USER: 'other' } }).changed, false);
  assert.ok(readFileSync(result.file, 'utf8') === initial, 'Existing credentials and configuration must stay unchanged');
});

test('setup fills missing values without replacing existing settings or following an env symlink', t => {
  const { temporary, root, home } = temporaryWorkspace(t);
  const file = join(root, '.env');
  writeFileSync(file, 'ORION_USERNAME=existing-user\nORION_PASSWORD=existing-password-fixture\n');
  setup({ root, home, environment: { USER: 'other', ORION_USERNAME: 'replacement-user' } });
  const values = parseEnv(readFileSync(file, 'utf8'));
  assert.equal(values.ORION_USERNAME, 'existing-user');
  assert.ok(values.ORION_PASSWORD === 'existing-password-fixture', 'An existing password must be retained');
  assert.ok(values.ORION_API_KEY.length >= 32);
  const target = join(temporary, 'external-env');
  writeFileSync(target, 'preserve external file');
  rmSync(file);
  symlinkSync(target, file);
  assert.throws(() => setup({ root, home, environment: {} }), /symlink/);
  assert.equal(readFileSync(target, 'utf8'), 'preserve external file');
});

test('setup migrates configuration to private home storage when repository permissions are ineffective', t => {
  const { root, home } = temporaryWorkspace(t);
  const initialResult = setup({ root, home, environment: { USER: 'steven' } });
  const original = readFileSync(initialResult.file, 'utf8');
  const migrated = setup({ root, home, environment: {}, canStorePrivateEnv: () => false });
  assert.equal(migrated.managed, true);
  assert.equal(migrated.changed, true);
  assert.equal(migrated.privateFile, managedEnvironmentPath(root, home));
  assert.ok(lstatSync(migrated.file).isSymbolicLink());
  assert.equal(realpathSync(migrated.file), migrated.privateFile);
  assert.equal(statSync(migrated.privateFile).mode & 0o777, 0o600);
  assert.equal(statSync(dirname(migrated.privateFile)).mode & 0o777, 0o700);
  assert.ok(readFileSync(migrated.file, 'utf8') === original, 'Migration must preserve all existing values');
  const repeated = setup({ root, home, environment: {} });
  assert.equal(repeated.managed, true);
  assert.equal(repeated.changed, false);
  assert.ok(readFileSync(repeated.file, 'utf8') === original, 'Managed setup must remain idempotent');
  assert.deepEqual(readdirSync(root), ['.env']);
});

test('setup creates new secrets only in private storage when the repository cannot protect files', t => {
  const { root, home } = temporaryWorkspace(t);
  const result = setup({ root, home, environment: {}, canStorePrivateEnv: () => false });
  assert.ok(lstatSync(result.file).isSymbolicLink());
  assert.equal(statSync(result.privateFile).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(root), ['.env']);
  assert.ok(parseEnv(readFileSync(result.privateFile, 'utf8')).ORION_API_KEY.length >= 32);
});

test('data selection rejects identical paths and symlink aliases, including future directories', t => {
  const { temporary, root, home } = temporaryWorkspace(t);
  const real = join(temporary, 'real');
  const alias = join(temporary, 'alias');
  mkdirSync(real);
  symlinkSync(real, alias);
  for (const suffix of ['', 'not-created-yet']) {
    assert.throws(() => selectedDataDirectory({
      ORION_DATA_DIR: join(real, suffix), ORION_TEST_DATA_DIR: join(alias, suffix),
    }, true, home, root), /must be different/);
  }
  assert.throws(() => selectedDataDirectory({ ORION_DATA_DIR: real, ORION_TEST_DATA_DIR: real }, false, home, root), /must be different/);
  assert.notEqual(selectedDataDirectory({}, false, home, root), selectedDataDirectory({}, true, home, root));
});

test('service arguments require an explicit production cutover and a separate CloudCLI unit', () => {
  assert.deepEqual(parseArguments(['install', '--test']), { action: 'install', test: true, dryRun: false, cutover: false });
  const cutover = parseArguments(['install', '--cutover', '--cloudcli-service', 'cloudcli.service']);
  assert.equal(cutover.cloudcliService, 'cloudcli.service');
  assert.equal(cutover.cutover, true);
  for (const arguments_ of [
    ['install', '--cutover'],
    ['install', '--test', '--cutover', '--cloudcli-service', 'cloudcli.service'],
    ['stop', '--cutover', '--cloudcli-service', 'cloudcli.service'],
    ['install', '--cloudcli-service', 'cloudcli.service'],
    ['install', '--cutover', '--cloudcli-service', 'orion.service'],
    ['install', '--cutover', '--cloudcli-service', 'orion-test.service'],
    ['install', '--cutover', '--cloudcli-service', 'cloudcli.service\nother.service'],
    ['install', '--unknown'],
  ]) assert.throws(() => parseArguments(arguments_));
});

test('service unit uses absolute executables, isolated overrides, and systemd-valid paths with spaces', t => {
  const { temporary, root, home } = temporaryWorkspace(t);
  const definition = createUnit({ root, home, node: process.execPath, environment: { PATH: '/usr/bin:/bin' }, test: true });
  assert.equal(definition.unitName, 'orion-test.service');
  assert.ok(definition.unit.includes(`WorkingDirectory=${root}\n`));
  assert.ok(definition.unit.includes(`ExecStart="${process.execPath}"`));
  assert.match(definition.unit, /Restart=on-failure/);
  assert.match(definition.unit, /UMask=0077/);
  assert.ok(definition.unit.indexOf(`EnvironmentFile=${definition.override}`) > definition.unit.indexOf(`EnvironmentFile=${join(root, '.env')}`));
  assert.equal(definition.overrideContent, 'ORION_TEST_MODE=true\nORION_HOST=127.0.0.1\n');
  assert.equal(createUnit({ root, home, environment: {} }).overrideContent, 'ORION_TEST_MODE=false\n');
  assert.throws(() => createUnit({ root: `${root}\nInjected=value` }), /absolute path/);
  const unitPath = join(temporary, definition.unitName);
  writeFileSync(unitPath, definition.unit);
  const result = spawnSync('systemd-analyze', ['--user', 'verify', unitPath], { encoding: 'utf8' });
  if (result.error?.code === 'ENOENT') {
    t.diagnostic('systemd-analyze is unavailable; unit structure was checked without native validation.');
    return;
  }
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /path is not absolute|Unknown key|EnvironmentFile=.*ignoring/);
});

test('online backup captures committed WAL data while the source remains open', async t => {
  const { root } = temporaryWorkspace(t);
  assert.equal(await backupDatabase(root), null);
  const source = new DatabaseSync(join(root, 'orion.sqlite'));
  try {
    source.exec("PRAGMA journal_mode=WAL; CREATE TABLE records (value TEXT); INSERT INTO records VALUES ('committed'); BEGIN IMMEDIATE; INSERT INTO records VALUES ('uncommitted');");
    assert.ok(existsSync(join(root, 'orion.sqlite-wal')));
    const destination = await backupDatabase(root);
    const restored = new DatabaseSync(destination, { readOnly: true });
    try {
      assert.deepEqual(restored.prepare('SELECT value FROM records').all().map(row => row.value), ['committed']);
      assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.equal(statSync(destination).mode & 0o777, 0o600);
      assert.equal(statSync(join(root, 'backups')).mode & 0o777, 0o700);
    } finally { restored.close(); }
    source.exec('ROLLBACK');
  } finally { source.close(); }
});

function updateFixture(t) {
  const workspace = temporaryWorkspace(t);
  const { root, home, temporary } = workspace;
  for (const directory of ['scripts', 'server', 'dist']) mkdirSync(join(root, directory));
  for (const file of ['setup.mjs', 'update.mjs']) cpSync(join(repositoryRoot, 'scripts', file), join(root, 'scripts', file));
  cpSync(join(repositoryRoot, 'server/paths.js'), join(root, 'server/paths.js'));
  writeFileSync(join(root, 'package.json'), '{"type":"module"}\n');
  setup({ root, home, environment: { USER: 'fixture' } });
  writeFileSync(join(root, 'dist/index.html'), 'previous build');
  const bin = join(temporary, 'bin');
  const log = join(temporary, 'commands.log');
  mkdirSync(bin);
  // These fixtures record commands; they never install packages or control a real service.
  const executable = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const name = path.basename(process.argv[1]);
fs.appendFileSync(process.env.OPERATIONS_LOG, JSON.stringify([name, ...args]) + '\\n');
if (name === 'npm' && args[0] === 'ci') {
  if (process.env.NODE_ENV === 'production' && !args.includes('--include=dev')) process.exit(2);
  if (process.env.OPERATIONS_FAIL_PHASE === 'install') process.exit(1);
}
if (name === 'npm' && args[0] === 'run') {
  const destination = args[args.indexOf('--outDir') + 1];
  fs.mkdirSync(destination, { recursive: true });
  fs.writeFileSync(path.join(destination, 'index.html'), 'new build');
  if (process.env.OPERATIONS_FAIL_PHASE === 'build') process.exit(1);
}
`;
  for (const name of ['npm', 'systemctl']) writeFileSync(join(bin, name), executable, { mode: 0o700 });
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('ORION_') && !['CLAUDE_CLI_PATH', 'CODEX_CLI_PATH'].includes(key)));
  Object.assign(environment, { PATH: `${bin}:${process.env.PATH || '/usr/bin:/bin'}`, NODE_ENV: 'production', OPERATIONS_LOG: log });
  return {
    ...workspace,
    calls: () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [],
    run: (extra = {}) => spawnSync(process.execPath, [join(root, 'scripts/update.mjs'), '--test', '--restart'], { env: { ...environment, ...extra }, encoding: 'utf8' }),
  };
}

test('updater includes build tools under NODE_ENV=production and restarts only the test service after success', t => {
  const fixture = updateFixture(t);
  const result = fixture.run();
  assert.equal(result.status, 0, result.stderr);
  const calls = fixture.calls();
  assert.deepEqual(calls[0], ['npm', 'ci', '--include=dev']);
  assert.deepEqual(calls.map(call => call[0]), ['npm', 'npm', 'systemctl']);
  assert.deepEqual(calls.at(-1), ['systemctl', '--user', 'restart', 'orion-test.service']);
  assert.equal(readFileSync(join(fixture.root, 'dist/index.html'), 'utf8'), 'new build');
  const savedBuilds = readdirSync(join(fixture.root, '.orion-update')).filter(name => name.startsWith('dist-'));
  assert.equal(savedBuilds.length, 1);
  assert.equal(readFileSync(join(fixture.root, '.orion-update', savedBuilds[0], 'index.html'), 'utf8'), 'previous build');
});

for (const phase of ['install', 'build']) {
  test(`updater preserves the previous build and never restarts after ${phase} failure`, t => {
    const fixture = updateFixture(t);
    const result = fixture.run({ OPERATIONS_FAIL_PHASE: phase });
    assert.equal(result.status, 1);
    assert.equal(readFileSync(join(fixture.root, 'dist/index.html'), 'utf8'), 'previous build');
    assert.ok(fixture.calls().every(call => call[0] !== 'systemctl'));
    assert.deepEqual(readdirSync(join(fixture.root, '.orion-update')), []);
  });
}
