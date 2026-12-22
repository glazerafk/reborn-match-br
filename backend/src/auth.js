import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { ApiError, bad, conflict, forbidden, unauthorized } from './errors.js';

const scryptAsync = promisify(scrypt);
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const DAY = 86_400_000;
export const SESSION_MS = 30 * DAY;

export const AVATARS = ['crosshair', 'bolt', 'shield', 'claw', 'wings', 'blade', 'peak', 'wave', 'diamond', 'crown', 'flame', 'orbit'];

const MODERATOR = ['admin.access', 'matches.result', 'reports.manage', 'disputes.manage', 'users.ban'];
const ADMIN = [...MODERATOR, 'matches.cancel', 'servers.manage', 'maps.manage', 'news.manage', 'users.elo', 'users.recovery', 'audit.view'];
export const PERMISSIONS = { player: [], moderator: MODERATOR, admin: ADMIN, owner: [...ADMIN, 'users.role'] };
export const ROLE_LEVEL = { player: 0, moderator: 1, admin: 2, owner: 3 };
export const can = (user, permission) => Boolean(user && PERMISSIONS[user.role]?.includes(permission));

export const sha256 = (value) => createHash('sha256').update(value).digest('hex');
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

export async function hashSecret(secret) {
  const salt = randomBytes(16);
  const key = await scryptAsync(secret, salt, 32, SCRYPT);
  return `scrypt$${salt.toString('base64url')}$${key.toString('base64url')}`;
}
const DUMMY = `scrypt$${randomBytes(16).toString('base64url')}$${randomBytes(32).toString('base64url')}`;
export async function verifySecret(secret, stored) {
  // Always compute the hash so response time does not reveal whether the account exists.
  const [, salt, expected] = (stored || DUMMY).split('$');
  const key = await scryptAsync(String(secret ?? ''), Buffer.from(salt, 'base64url'), 32, SCRYPT);
  return timingSafeEqual(key, Buffer.from(expected, 'base64url')) && Boolean(stored);
}

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function readableCode(groups, size) {
  const chars = [];
  while (chars.length < groups * size) {
    for (const byte of randomBytes(32)) {
      if (byte < 248 && chars.length < groups * size) chars.push(ALPHABET[byte % 31]);
    }
  }
  return Array.from({ length: groups }, (_, i) => chars.slice(i * size, (i + 1) * size).join('')).join('-');
}
const normalizeCode = (code) => String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

export function checkNickname(value) {
  const nickname = typeof value === 'string' ? value.trim() : '';
  if (!/^[A-Za-z0-9_-]{3,16}$/.test(nickname)) throw bad('Nickname: use 3 to 16 letters, numbers, hyphens or underscores.');
  if (/^(deleted-|admin$|moderator$|system$)/i.test(nickname)) throw bad('That nickname is reserved.');
  return nickname;
}
function checkPassword(value) {
  if (typeof value !== 'string' || value.length < 10 || value.length > 128) throw bad('Password: use 10 to 128 characters.');
  return value;
}

export function createAuth({ db, now }) {
  const byNickname = (nickname) => db.get('SELECT * FROM users WHERE nickname = ? AND deleted_at IS NULL', String(nickname ?? '').trim());

  function createSession(userId, kind = 'web') {
    const token = randomToken();
    db.run('INSERT INTO sessions (token_hash, user_id, kind, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
      sha256(token), userId, kind, now(), now() + SESSION_MS);
    return token;
  }

  async function newRecovery(userId) {
    const code = readableCode(4, 5);
    db.run('UPDATE users SET recovery_hash = ? WHERE id = ?', await hashSecret(normalizeCode(code)), userId);
    return code;
  }

  return {
    createSession,
    newRecovery,

    userFromToken(token) {
      if (!token) return null;
      return db.get(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ? AND s.expires_at > ? AND u.deleted_at IS NULL`, sha256(token), now()) ?? null;
    },

    async register({ nickname, password, avatar }) {
      const nick = checkNickname(nickname);
      checkPassword(password);
      if (password.toLowerCase().includes(nick.toLowerCase())) throw bad('The password cannot contain the nickname.');
      const hash = await hashSecret(password);
      if (db.get('SELECT 1 FROM users WHERE nickname = ?', nick)) throw conflict('That nickname is already taken.', 'nickname_taken');
      const { lastInsertRowid } = db.run('INSERT INTO users (nickname, password_hash, avatar, created_at) VALUES (?, ?, ?, ?)',
        nick, hash, AVATARS.includes(avatar) ? avatar : AVATARS[randomInt(AVATARS.length)], now());
      const userId = Number(lastInsertRowid);
      return { userId, recoveryCode: await newRecovery(userId) };
    },

    async login({ nickname, password }) {
      const user = byNickname(nickname);
      if (!(await verifySecret(password, user?.password_hash))) throw new ApiError(401, 'invalid_login', 'Incorrect nickname or password.');
      return user;
    },

    async recover({ nickname, recovery_code: code, password }) {
      const user = byNickname(nickname);
      checkPassword(password);
      if (!(await verifySecret(normalizeCode(code), user?.recovery_hash))) throw new ApiError(401, 'invalid_recovery', 'Incorrect nickname or recovery code.');
      db.run('UPDATE users SET password_hash = ? WHERE id = ?', await hashSecret(password), user.id);
      db.run('DELETE FROM sessions WHERE user_id = ?', user.id);
      return { userId: user.id, recoveryCode: await newRecovery(user.id) };
    },

    async changePassword(user, { current, password }) {
      if (!(await verifySecret(current, user.password_hash))) throw bad('The current password is incorrect.');
      checkPassword(password);
      db.run('UPDATE users SET password_hash = ? WHERE id = ?', await hashSecret(password), user.id);
      db.run('DELETE FROM sessions WHERE user_id = ?', user.id);
    },

    async deleteAccount(user, password) {
      if (!(await verifySecret(password, user.password_hash))) throw bad('The password is incorrect.');
      if (user.role === 'owner') throw forbidden('Transfer the owner role before deleting this account.');
      if (db.get(`SELECT 1 FROM match_players mp JOIN matches m ON m.id = mp.match_id
        WHERE mp.user_id = ? AND m.state IN ('ready','voting','waiting_server','live','awaiting_result')`, user.id)) {
        throw conflict('Finish your current match before deleting this account.');
      }
      db.tx(() => {
        // Other players' matches are preserved; the identity is erased.
        db.run(`UPDATE users SET nickname = 'deleted-' || id, password_hash = NULL, recovery_hash = NULL,
          avatar = 'crosshair', role = 'player', public_history = 0, deleted_at = ? WHERE id = ?`, now(), user.id);
        db.run('DELETE FROM sessions WHERE user_id = ?', user.id);
        db.run('DELETE FROM queue WHERE user_id = ?', user.id);
      });
    },

    logout: (token) => { if (token) db.run('DELETE FROM sessions WHERE token_hash = ?', sha256(token)); },
    logoutAll: (userId) => db.run('DELETE FROM sessions WHERE user_id = ?', userId),
    cleanup() {
      db.run('DELETE FROM sessions WHERE expires_at <= ?', now());
      db.run('DELETE FROM launcher_auth WHERE expires_at <= ?', now() - 60_000);
    },

    requireUser(user) { if (!user) throw unauthorized(); return user; },
    requirePermission(user, permission) {
      if (!user) throw unauthorized();
      if (!can(user, permission)) throw forbidden();
      return user;
    },
  };
}