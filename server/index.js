import { loadConfig } from './config.js';
import { createApp } from './app.js';
import { createProviders } from './providers/index.js';

process.umask(0o077);
const config = loadConfig();
const runtime = await createApp({ config, providers: createProviders(config), scheduler: false });
const server = runtime.app.listen(config.port, config.host, error => {
  if (error) return;
  runtime.jobs.startScheduler();
  console.log(`Orion ${config.testMode ? '(test)' : ''} listening on http://${config.host}:${config.port}`);
});
server.on('error', async error => { console.error(`Orion failed to listen: ${error.message}`); await runtime.close(); process.exitCode = 1; });
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  console.log('Orion stopping; active executions will be marked interrupted.');
  const force = setTimeout(() => process.exit(1), 15000); force.unref();
  server.close();
  await runtime.close();
  clearTimeout(force);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
