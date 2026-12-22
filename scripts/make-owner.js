import { existsSync } from 'node:fs';
import path from 'node:path';
import { loadConfig, ROOT } from '../backend/src/config.js';
import { openDatabase } from '../backend/src/db.js';

if (existsSync(path.join(ROOT, '.env'))) process.loadEnvFile(path.join(ROOT, '.env'));
const nickname = process.argv[2];
if (!nickname) { console.error('Usage: reborn.cmd owner YourNickname'); process.exit(1); }
const db = openDatabase(loadConfig().databasePath);
const user = db.get('SELECT id, role FROM users WHERE nickname = ? AND deleted_at IS NULL', nickname);
if (!user) {
  console.error('Account not found. Create it on the site first.');
  process.exitCode = 1;
} else {
  db.run("UPDATE users SET role = 'owner' WHERE id = ?", user.id);
  db.run('INSERT INTO audit_log (action, target, details, created_at) VALUES (?, ?, ?, ?)', 'Promoted to owner from the terminal', nickname, `${user.role} → owner`, Date.now());
  console.log(`${nickname} is now the platform owner. Reload the site.`);
}
db.close();
