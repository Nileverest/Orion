#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, chmodSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertNodeVersion, loadEnvironment, repositoryRoot, selectedDataDirectory } from './setup.mjs';

const usage = 'Usage: node scripts/service.mjs <install|print|status|restart|stop> [--test] [--dry-run] [--cutover --cloudcli-service NAME.service]';

export function parseArguments(args) {
  const options = { action: args[0] || 'install', test: false, dryRun: false, cutover: false };
  for (let index = 1; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--test') options.test = true;
    else if (argument === '--dry-run') options.dryRun = true;
    else if (argument === '--cutover') options.cutover = true;
    else if (argument === '--cloudcli-service') options.cloudcliService = args[++index];
    else throw new Error(usage);
  }
  if (!['install', 'print', 'status', 'restart', 'stop'].includes(options.action)) throw new Error(usage);
  if (options.cutover && (options.test || options.action !== 'install')) throw new Error('--cutover is only valid for a production install.');
  if (options.cutover && !options.cloudcliService) throw new Error('Cutover requires --cloudcli-service NAME.service.');
  if (options.cloudcliService && (!options.cutover || !/^[a-zA-Z0-9_.@-]+\.service$/.test(options.cloudcliService) || ['orion.service', 'orion-test.service'].includes(options.cloudcliService))) {
    throw new Error('Provide an explicit CloudCLI user service name with --cutover.');
  }
  return options;
}

function quoteUnit(value, command = false) {
  if (/[\r\n\0]/.test(value)) throw new Error('Service paths and environment values must fit on one line.');
  const escaped = value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%');
  return `"${command ? escaped.replaceAll('$', '$$') : escaped}"`;
}

export function createUnit({ root = repositoryRoot, home = homedir(), node = process.execPath, environment = process.env, test = false } = {}) {
  if (!root.startsWith('/') || /[\r\n\0]/.test(root) || root !== root.trim()) throw new Error('WorkingDirectory must be an absolute path without surrounding whitespace.');
  const unitName = test ? 'orion-test.service' : 'orion.service';
  const override = join(home, '.config/orion', test ? 'test-service.env' : 'service.env');
  const runtimePath = [...new Set([dirname(node), join(home, '.local/bin'), ...(environment.PATH || '/usr/local/bin:/usr/bin:/bin').split(':')])].filter(Boolean).join(':');
  const unit = `[Unit]\nDescription=Orion agent workspace${test ? ' (isolated test)' : ''}\nAfter=network.target\n\n[Service]\nType=simple\nWorkingDirectory=${root.replaceAll('%', '%%')}\nEnvironment=${quoteUnit(`PATH=${runtimePath}`)}\nEnvironment=NODE_ENV=production\nEnvironmentFile=${join(root, '.env').replaceAll('%', '%%')}\nEnvironmentFile=${override.replaceAll('%', '%%')}\nExecStart=${quoteUnit(node, true)} ${quoteUnit(join(root, 'server/index.js'), true)}\nRestart=on-failure\nRestartSec=3\nTimeoutStopSec=30\nKillMode=control-group\nUMask=0077\n\n[Install]\nWantedBy=default.target\n`;
  return { unitName, unit, override, overrideContent: `ORION_TEST_MODE=${test ? 'true' : 'false'}\n${test ? `ORION_HOST=${environment.ORION_TEST_HOST || '127.0.0.1'}\n` : ''}` };
}

function systemctl(args, { quiet = false, allowFailure = false } = {}) {
  const result = spawnSync('systemctl', ['--user', ...args], { stdio: quiet ? 'ignore' : 'inherit' });
  if (!allowFailure && (result.error || result.status !== 0)) throw new Error(`systemctl --user ${args[0]} failed. Check the user systemd session and journal.`);
  return !result.error && result.status === 0;
}

async function assertFreePort(host, port) {
  await new Promise((resolveReady, reject) => {
    const server = createServer();
    server.once('error', () => reject(new Error(`Port ${port} is unavailable. Use test mode or free the configured port before installing.`)));
    server.listen({ host, port, exclusive: true }, () => server.close(resolveReady));
  });
}

async function waitForHealth(host, port, unitName) {
  const healthHost = ['0.0.0.0', '::'].includes(host) ? '127.0.0.1' : host;
  const url = `http://${healthHost.includes(':') ? `[${healthHost}]` : healthHost}:${port}/api/health`;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.ok && systemctl(['is-active', '--quiet', unitName], { quiet: true, allowFailure: true })) return;
    } catch { /* The service may still be starting. */ }
    await new Promise(resolveWait => setTimeout(resolveWait, 250));
  }
  throw new Error(`Orion did not become healthy; inspect journalctl --user -u ${unitName}.`);
}

export async function main(args = process.argv.slice(2)) {
  assertNodeVersion();
  const options = parseArguments(args);
  const environment = loadEnvironment();
  const definition = createUnit({ environment, test: options.test });
  if (options.action === 'print' || options.dryRun) {
    console.log(definition.unit);
    console.log(`# Runtime overrides in ${definition.override}\n${definition.overrideContent}`);
    return;
  }
  if (process.platform !== 'linux') throw new Error('The service installer requires Linux and systemd --user.');
  if (options.action !== 'install') {
    systemctl([options.action, definition.unitName]);
    return;
  }
  if (!existsSync(join(repositoryRoot, '.env'))) throw new Error('Run npm run setup first.');
  if (!existsSync(join(repositoryRoot, 'dist/index.html'))) throw new Error('Run npm ci --include=dev and npm run build before installing the service.');
  selectedDataDirectory(environment, options.test);
  const host = options.test ? environment.ORION_TEST_HOST || '127.0.0.1' : environment.ORION_HOST || '127.0.0.1';
  const port = Number(options.test ? environment.ORION_TEST_PORT || 3101 : environment.ORION_PORT || 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('The configured service port is invalid.');
  const wasActive = systemctl(['is-active', '--quiet', definition.unitName], { quiet: true, allowFailure: true });
  const wasEnabled = systemctl(['is-enabled', '--quiet', definition.unitName], { quiet: true, allowFailure: true });
  if (!wasActive && !options.cutover) await assertFreePort(host, port);
  systemctl(['show-environment'], { quiet: true });
  const units = join(homedir(), '.config/systemd/user');
  mkdirSync(units, { recursive: true });
  mkdirSync(dirname(definition.override), { recursive: true, mode: 0o700 });
  writeFileSync(definition.override, definition.overrideContent, { mode: 0o600 });
  chmodSync(definition.override, 0o600);
  writeFileSync(join(units, definition.unitName), definition.unit, { mode: 0o644 });
  systemctl(['daemon-reload']);
  const cloudcliWasActive = options.cutover && systemctl(['is-active', '--quiet', options.cloudcliService], { quiet: true, allowFailure: true });
  try {
    if (options.cutover) {
      systemctl(['stop', options.cloudcliService]);
      if (!wasActive) await assertFreePort(host, port);
    }
    systemctl(['enable', '--now', definition.unitName]);
    if (wasActive) systemctl(['restart', definition.unitName]);
    await waitForHealth(host, port, definition.unitName);
  } catch (error) {
    if (options.cutover) {
      systemctl(['stop', definition.unitName], { allowFailure: true });
      if (!wasEnabled) systemctl(['disable', definition.unitName], { allowFailure: true });
      if (cloudcliWasActive) systemctl(['start', options.cloudcliService], { allowFailure: true });
    }
    throw error;
  }
  console.log(`${definition.unitName} is enabled and healthy on ${host}:${port}.`);
  if (options.cutover) console.log(`${options.cloudcliService} was stopped. Its enabled state was preserved; disable it after accepting the cutover to prevent a reboot port conflict.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(`Service command failed: ${error.message}`); process.exitCode = 1; });
}
