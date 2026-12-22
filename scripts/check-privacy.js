/** Looks for personal data and secrets in the files that would go to GitHub. */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from '../backend/src/config.js';

const IGNORE = new Set(['node_modules', '.git', 'data', 'backups', '.env', 'package-lock.json']);
const PERSONAL = [os.userInfo().username, os.hostname(), ...(process.env.PRIVATE_TERMS ?? '').split(',')]
  .map((s) => s.trim().toLowerCase()).filter((s) => s.length > 3 && !['runner', 'root', 'user', 'admin', 'administrator', 'runneradmin'].includes(s));
const RULES = [
  ['path containing a username', /([A-Z]:\\+Users\\+|\/home\/|\/Users\/)(?!runner)[\w.-]+/i],
  ['email', /[\w.+-]+@(?!example\.|users\.noreply\.github\.com)[\w-]+\.[a-z]{2,}/i],
  ['key or token', /-----BEGIN [A-Z ]*PRIVATE KEY|gh[pousr]_\w{30,}|github_pat_\w{30,}|eyJ[\w-]{20,}\.[\w-]{20,}/],
  ['SteamID', /7656119\d{10}/],
];
// Documentation ranges, local addresses and software versions do not identify anyone.
const SAFE_IP = /^(0\.|10\.|127\.|192\.168\.|169\.254\.|172\.\d+\.|100\.|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)/;

function* walk(folder) {
  for (const name of readdirSync(folder)) {
    if (IGNORE.has(name)) continue;
    const full = path.join(folder, name);
    if (statSync(full).isDirectory()) yield* walk(full);
    else if (!/\.(woff2|png|ico)$/.test(name)) yield full;
  }
}

const problems = [];
let count = 0;
for (const file of walk(ROOT)) {
  count++;
  readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    const at = `${path.relative(ROOT, file)}:${i + 1}`;
    for (const [label, pattern] of RULES) if (pattern.test(line)) problems.push(`${at}: ${label}`);
    if (PERSONAL.some((term) => line.toLowerCase().includes(term))) problems.push(`${at}: user or computer name`);
    for (const ip of line.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) ?? []) if (!SAFE_IP.test(ip)) problems.push(`${at}: public IP address`);
  });
}
if (problems.length) { console.error(`Found:\n${problems.join('\n')}`); process.exit(1); }
console.log(`${count} files checked: no personal data or secrets found.`);
