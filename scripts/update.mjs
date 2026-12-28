#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, chmodSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertNodeVersion, loadEnvironment, repositoryRoot, selectedDataDirectory } from './setup.mjs';

export async function backupDatabase(dataDirectory, stamp = `${new Date().toISOString().replaceAll(':', '-')}-${randomBytes(4).toString('hex')}`) {
  const source = join(dataDirectory, 'orion.sqlite');
  if (!existsSync(source)) return null;
  const backups = join(dataDirectory, 'backups');
  mkdirSync(backups, { recursive: true, mode: 0o700 });
  chmodSync(backups, 0o700);
  const destination = join(backups, `orion-${stamp}.sqlite`);
  const { DatabaseSync, backup } = await import('node:sqlite');
  const database = new DatabaseSync(source, { readOnly: true });
  try {
    database.exec('PRAGMA busy_timeout = 10000');
    await backup(database, destination);
    chmodSync(destination, 0o600);
    return destination;
  } catch (error) {
    rmSync(destination, { force: true });
    throw error;
  } finally {
    database.close();
  }
}

function command(executable, args) {
  const result = spawnSync(executable, args, { cwd: repositoryRoot, stdio: 'inherit', env: process.env });
  if (result.error || result.status !== 0) throw new Error(`${executable} ${args[0]} failed.`);
}

export async function main(args = process.argv.slice(2)) {
  assertNodeVersion();
  if (args.some(argument => !['--test', '--restart', '--backup-only'].includes(argument))) throw new Error('Usage: node scripts/update.mjs [--test] [--restart | --backup-only]');
  if (args.includes('--restart') && args.includes('--backup-only')) throw new Error('--backup-only cannot be combined with --restart.');
  if (!existsSync(join(repositoryRoot, '.env'))) throw new Error('Run npm run setup first.');
  process.umask(0o077);
  const test = args.includes('--test');
  const environment = loadEnvironment();
  const dataDirectory = selectedDataDirectory(environment, test);
  const saved = await backupDatabase(dataDirectory);
  console.log(saved ? `Consistent SQLite backup saved: ${saved}` : 'No SQLite database exists yet; no database backup was needed.');
  if (args.includes('--backup-only')) return;
  const workspace = join(repositoryRoot, '.orion-update');
  const stamp = `${Date.now()}-${randomBytes(4).toString('hex')}`;
  const staging = join(workspace, `build-${stamp}`);
  const previous = join(workspace, `dist-${stamp}`);
  const destination = join(repositoryRoot, 'dist');
  mkdirSync(workspace, { recursive: true, mode: 0o700 });
  try {
    command('npm', ['ci', '--include=dev']);
    command('npm', ['run', 'build', '--', '--outDir', staging, '--emptyOutDir']);
    if (!existsSync(join(staging, 'index.html'))) throw new Error('Build did not produce index.html; the previous build was preserved.');
    if (existsSync(destination)) renameSync(destination, previous);
    try { renameSync(staging, destination); }
    catch (error) {
      if (existsSync(previous)) renameSync(previous, destination);
      throw error;
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  if (args.includes('--restart')) {
    command('systemctl', ['--user', 'restart', test ? 'orion-test.service' : 'orion.service']);
    console.log(`${test ? 'orion-test.service' : 'orion.service'} restarted after a successful build. Check /api/health and the journal.`);
  } else console.log('Build installed. Restart the intended Orion service when ready, or use --restart on a future update.');
  console.log('No Git fetch, pull, commit, or push was performed. Previous frontend builds are retained in .orion-update/.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(`Update failed: ${error.message}`); process.exitCode = 1; });
}
