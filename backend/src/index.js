import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig, ROOT } from './config.js';
import { createApp } from './server.js';

const envFile = path.join(ROOT, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const config = loadConfig();
const app = createApp(config);
const pidFile = path.join(ROOT, 'database/data/backend.pid');

let port;
try {
  port = await app.listen();
} catch (error) {
  console.error(error.code === 'EADDRINUSE' ? `Port ${config.port} is already in use. Is the backend already running?` : `Failed to start: ${error.message}`);
  process.exit(1);
}
mkdirSync(path.dirname(pidFile), { recursive: true });
writeFileSync(pidFile, String(process.pid));
console.log(`Reborn Match SA running at http://${config.host}:${port} (Ctrl+C to stop)`);
if (!['127.0.0.1', '::1', 'localhost'].includes(config.host)) {
  console.warn('WARNING: HOST is not local. The backend is reachable from the network; use a tunnel instead of opening ports.');
}

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  await app.close();
  rmSync(pidFile, { force: true });
  process.exit(0);
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) process.on(signal, shutdown);