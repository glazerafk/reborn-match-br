/** Consistent copy of the database, even while the backend is running. Keeps the 14 most recent backups. */
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { loadConfig, ROOT } from '../backend/src/config.js';

if (existsSync(path.join(ROOT, '.env'))) process.loadEnvFile(path.join(ROOT, '.env'));
const { databasePath } = loadConfig();
if (!existsSync(databasePath)) { console.error('Database not found. Has the backend ever been started?'); process.exit(1); }

const folder = path.join(ROOT, 'database/backups');
mkdirSync(folder, { recursive: true });
const name = `reborn-match-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`;
const source = new DatabaseSync(databasePath, { readOnly: true });
await backup(source, path.join(folder, name));
source.close();

const copy = new DatabaseSync(path.join(folder, name));
const check = copy.prepare('PRAGMA integrity_check').get().integrity_check;
copy.close();
if (check !== 'ok') { console.error(`Backup failed the integrity check: ${check}`); process.exit(1); }
for (const old of readdirSync(folder).filter((f) => /^reborn-match-[\d-]+\.db$/.test(f)).sort().slice(0, -14)) rmSync(path.join(folder, old));
console.log(`Backup verified: database/backups/${name}`);
