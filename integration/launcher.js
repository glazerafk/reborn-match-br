/**
 * Compatibility with the Reborn Client "Server" field (observed in version 1.0.40).
 *
 * The field is the base URL (web_base_url) of the ENTIRE launcher API. Only routes that the
 * client's embedded script really calls are here. Sensitive routes (HWID, Steam ticket, cloud,
 * screenshots, crash reports) have their body discarded unread. Nothing is forwarded to
 * rbrn.cc: a proxy would put players' official sessions within reach of this platform.
 */
import { sha256, randomToken, readableCode } from '../backend/src/auth.js';
import { ApiError, bad, notFound } from '../backend/src/errors.js';

const LINK_MS = 10 * 60_000;

/** Native launcher tabs -> platform pages. */
export function launcherRedirect(pathname) {
  const fixed = { '/store': '/', '/community': '/matchmaking', '/market': '/ranking', '/workshop': '/matches', '/inventory': '/profile', '/friends': '/ranking', '/wallet': '/' }[pathname];
  if (fixed) return `/#${fixed}`;
  if (/^\/profiles\/\d+$/.test(pathname)) return '/#/profile';
  if (/^\/community\/post\/\d+$/.test(pathname)) return '/#/';
  return null;
}

const DISCARDED = [
  'POST /api/launcher/check-steam-ticket', 'POST /api/launcher/overlay-session', 'POST /api/launcher/crash-report',
  'POST /api/launcher/screenshot', 'GET /api/cloud/manifest', 'GET /api/cloud/file', 'PUT /api/cloud/file',
  'GET /api/updates/manifest', 'GET /api/game/manifest',
];

/** Returns the response for routes whose body must not be read, or null. */
export function discardSensitive(method, pathname) {
  // The launcher sends the HWID after sign-in; we acknowledge it without reading or storing it.
  if (method === 'POST' && pathname === '/api/launcher/hwid') return { status: 200, body: { ok: true } };
  if (DISCARDED.includes(`${method} ${pathname}`)) return { status: 501, body: { ok: false, error: 'not_supported' } };
  return null;
}

export function registerLauncherRoutes(router, { db, now, auth, limiter, onlineCount }) {
  router.get('/api/launcher/me', ({ user }) => {
    const news = db.all('SELECT n.id, n.title, n.created_at, u.nickname FROM news n LEFT JOIN users u ON u.id = n.author_id ORDER BY n.id DESC LIMIT 4');
    return {
      authenticated: Boolean(user),
      user: user ? {
        // Internal identifier of this platform; it is not a SteamID.
        steamid64: String(user.id), persona_name: user.nickname, username: user.nickname,
        avatar_url: `/assets/avatars/${user.avatar}.svg`, balance_formatted: `${user.elo} Elo`, online_status: 'online',
      } : null,
      friends: [], incoming_friend_requests: 0, unread_messages: [], unread_by_friend: {}, workshop_subscriptions: [],
      metrics: {
        active_listings: 0, approved_maps: db.get('SELECT COUNT(*) AS n FROM maps WHERE active = 1').n,
        online_ingame: onlineCount(), total_players: db.get('SELECT COUNT(*) AS n FROM users WHERE deleted_at IS NULL').n,
      },
      news: news.map((n) => ({
        id: n.id, title: n.title, author: n.nickname ?? 'Staff', category: 'announcement', comments: 0, likes: 0,
        created_at: new Date(n.created_at).toLocaleString('en-GB', { timeZone: 'America/Sao_Paulo' }).replace(',', ''),
      })),
    };
  });

  router.get('/api/achievements', () => ({ ok: false }));
  router.post('/api/launcher/presence', () => ({ ok: true }));
  router.get('/lang/:code', () => ({ ok: true }));
  router.get('/api/chat/messages/:id', ({ params }) => ({ ok: false, friend_sid: params.id, messages: [] }));
  router.post('/api/chat/messages/:id', () => ({ ok: false }));
  router.post('/api/launcher/logout', (ctx) => { ctx.endSession(); return { ok: true }; });

  router.post('/api/launcher/auth/start', ({ ip, publicUrl }) => {
    limiter.hit(`launcher:${ip}`, 10, 10 * 60_000);
    const code = randomToken(18);
    const userCode = readableCode(2, 4);
    const secret = randomToken();
    db.run('INSERT INTO launcher_auth (code, user_code, secret_hash, expires_at) VALUES (?, ?, ?, ?)', code, userCode, sha256(secret), now() + LINK_MS);
    return { ok: true, code, user_code: userCode, poll_secret: secret, auth_url: `${publicUrl}/#/link?code=${userCode}` };
  });

  router.post('/api/launcher/auth/poll/:code', (ctx) => {
    const row = db.get('SELECT * FROM launcher_auth WHERE code = ?', ctx.params.code);
    const valid = row && row.expires_at > now() && row.secret_hash === sha256(String(ctx.req.headers['x-launcher-poll-secret'] ?? ''));
    if (!valid) throw new ApiError(410, 'expired', 'Code expired.');
    if (!row.user_id) return { status: 'pending' };
    db.run('DELETE FROM launcher_auth WHERE code = ?', row.code);
    ctx.startSession(row.user_id, 'launcher');
    return { status: 'complete' };
  });

  /** Called by the /link page, with the player already signed in on the site. */
  router.post('/api/launcher/link', ({ user, body }) => {
    auth.requireUser(user);
    limiter.hit(`link:${user.id}`, 10, 10 * 60_000);
    const code = String(body.code ?? '').toUpperCase().trim();
    if (!/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) throw bad('Invalid code.');
    const { changes } = db.run('UPDATE launcher_auth SET user_id = ? WHERE user_code = ? AND user_id IS NULL AND expires_at > ?', user.id, code, now());
    if (!changes) throw notFound('Code not found or expired. Generate another one in the launcher.');
    return { ok: true };
  });
}