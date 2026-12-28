import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApp } from '../server/app.js';
import { fakeProviders } from './helpers.js';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orion-browser-'));
const projectPath = path.join(root, 'project'); await fs.mkdir(projectPath);
await fs.writeFile(path.join(projectPath, 'README.md'), '# Browser fixture\nA real file preview.');
const runtime = await createApp({ config: { dataDir: path.join(root, 'data'), staticDir: path.resolve('dist'), username: 'tester', password: 'test-password-only', apiKey: 'browser-test-key-that-is-long-enough-123', cookieSecret: 'browser-test-secret-that-is-long-enough-123', corsOrigins: ['*'], secureCookie: false, maxUploadBytes: 1024 * 1024, allowProviderUpdates: false, testMode: true }, providers: fakeProviders(), scheduler: false });
runtime.store.put('projects', { id: randomUUID(), name: 'Browser project', path: projectPath, createdAt: new Date().toISOString() });
const server = runtime.app.listen(3121, '127.0.0.1', () => console.log('Browser test fixture on port 3121'));
async function close() { server.close(); await runtime.close(); server.closeAllConnections(); await fs.rm(root, { recursive: true, force: true }); }
process.on('SIGTERM', () => close().then(() => process.exit()));
process.on('SIGINT', () => close().then(() => process.exit()));
