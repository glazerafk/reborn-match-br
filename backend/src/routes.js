import { createHmac, timingSafeEqual } from 'node:crypto';
import { AVATARS, checkNickname } from './auth.js';
import { ApiError, bad, conflict, integer, notFound, text, unauthorized } from './errors.js';
import { connection } from './hosting.js';
import { RANKS } from './rating.js';

const MINUTE = 60_000;
export const REPORT_REASONS = ['Cheating', 'Toxic behavior', 'Abandoned the match', 'Griefing', 'Offensive nickname', 'Other'];

const id = (value) => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) throw bad('Invalid identifier.');
  return n;
};

/** ctx: { req, params, query, body, user, ip, startSession(userId), endSession() } */
export function registerRoutes(router, { db, now, auth, matchmaking, hosting, results, views, limiter, realtime }) {
  const need = (ctx) => auth.requireUser(ctx.user);
  const audit = (actor, action, target = '', details = '') =>
    db.run('INSERT INTO audit_log (actor_id, action, target, details, created_at) VALUES (?, ?, ?, ?, ?)', actor?.id ?? null, action, String(target), details, now());
  const staff = (permission, handler) => (ctx) => { auth.requirePermission(ctx.user, permission); return handler(ctx); };
  const reload = (user) => db.get('SELECT * FROM users WHERE id = ?', user.id);

  // --- Public
  router.get('/api/health', () => ({ ok: true }));
  router.get('/api/meta', () => ({ ranks: RANKS, avatars: AVATARS, reportReasons: REPORT_REASONS }));
  router.get('/api/overview', () => views.overview());
  router.get('/api/ranking', ({ query }) => views.ranking({ page: query.get('page'), q: query.get('q') ?? '' }));
  router.get('/api/matches', ({ query }) => views.matches({ filter: query.get('filter'), page: query.get('page') }));
  router.get('/api/matches/:id', ({ params, user }) => views.match(id(params.id), user));
  router.get('/api/players/:nick', ({ params, user }) => views.player(params.nick, user));
  router.get('/api/players/:nick/matches', ({ params, user, query }) => views.playerMatches(params.nick, user, query.get('page')));

  // --- Account
  router.post('/api/auth/register', async (ctx) => {
    limiter.hit(`register:${ctx.ip}`, 5, 60 * MINUTE);
    const { userId, recoveryCode } = await auth.register(ctx.body);
    realtime.broadcastOverview();
    return { ...ctx.startSession(userId), recoveryCode };
  });
  router.post('/api/auth/login', async (ctx) => {
    limiter.hit(`login:${ctx.ip}`, 20, 10 * MINUTE);
    limiter.hit(`login:${ctx.ip}:${String(ctx.body.nickname).slice(0, 16).toLowerCase()}`, 8, 10 * MINUTE);
    return ctx.startSession((await auth.login(ctx.body)).id);
  });
  router.post('/api/auth/recover', async (ctx) => {
    limiter.hit(`recover:${ctx.ip}`, 5, 30 * MINUTE);
    const { userId, recoveryCode } = await auth.recover(ctx.body);
    return { ...ctx.startSession(userId), recoveryCode };
  });
  router.post('/api/auth/logout', (ctx) => { ctx.endSession(); return { ok: true }; });
  router.get('/api/me', (ctx) => views.me(need(ctx)));
  router.patch('/api/me', (ctx) => {
    const user = need(ctx);
    const { nickname, avatar, publicHistory } = ctx.body;
    if (avatar !== undefined) {
      if (!AVATARS.includes(avatar)) throw bad('Invalid avatar.');
      db.run('UPDATE users SET avatar = ? WHERE id = ?', avatar, user.id);
    }
    if (publicHistory !== undefined) db.run('UPDATE users SET public_history = ? WHERE id = ?', publicHistory ? 1 : 0, user.id);
    if (nickname !== undefined && nickname !== user.nickname) {
      const nick = checkNickname(nickname);
      if (db.get('SELECT 1 FROM users WHERE nickname = ? AND id <> ?', nick, user.id)) throw conflict('That nickname is already taken.');
      limiter.hit(`nick:${user.id}`, 2, 24 * 60 * MINUTE);
      db.run('UPDATE users SET nickname = ? WHERE id = ?', nick, user.id);
    }
    return views.me(reload(user));
  });
  router.post('/api/me/password', async (ctx) => {
    const user = need(ctx);
    limiter.hit(`password:${user.id}`, 5, 30 * MINUTE);
    await auth.changePassword(user, ctx.body);
    return ctx.startSession(user.id);
  });
  router.post('/api/me/recovery', async (ctx) => {
    const user = need(ctx);
    limiter.hit(`password:${user.id}`, 5, 30 * MINUTE);
    await auth.login({ nickname: user.nickname, password: ctx.body.password });
    return { recoveryCode: await auth.newRecovery(user.id) };
  });
  router.post('/api/me/sessions/clear', (ctx) => { auth.logoutAll(need(ctx).id); ctx.endSession(); return { ok: true }; });
  router.post('/api/me/delete', async (ctx) => {
    const user = need(ctx);
    limiter.hit(`password:${user.id}`, 5, 30 * MINUTE);
    await auth.deleteAccount(user, ctx.body.password);
    ctx.endSession();
    realtime.broadcastOverview();
    return { ok: true };
  });

  // --- Queue and matches
  router.post('/api/queue', (ctx) => {
    const user = need(ctx);
    limiter.hit(`queue:${user.id}`, 20, 5 * MINUTE);
    matchmaking.join(user);
    realtime.sendMe([user.id]);
    return views.me(user);
  });
  router.delete('/api/queue', (ctx) => {
    const user = need(ctx);
    matchmaking.leave(user.id);
    realtime.sendMe([user.id]);
    return views.me(user);
  });
  const matchAction = (action) => (ctx) => {
    const user = need(ctx);
    const matchId = id(ctx.params.id);
    action(matchId, user, ctx.body);
    return views.match(matchId, user);
  };
  router.post('/api/matches/:id/accept', matchAction((m, u) => matchmaking.accept(m, u.id)));
  router.post('/api/matches/:id/decline', matchAction((m, u) => matchmaking.decline(m, u.id)));
  router.post('/api/matches/:id/vote', matchAction((m, u, b) => matchmaking.vote(m, u.id, b.map)));
  router.post('/api/matches/:id/claim', matchAction((m, u, b) => results.claim(m, u.id, b.scoreA, b.scoreB)));
  router.post('/api/matches/:id/dispute', matchAction((m, u, b) => results.openDispute(m, u.id, text(b.reason, { name: 'Reason', min: 10, max: 1000 }))));

  router.post('/api/reports', (ctx) => {
    const user = need(ctx);
    limiter.hit(`report:${user.id}`, 5, 60 * MINUTE);
    const target = db.get('SELECT id FROM users WHERE nickname = ? AND deleted_at IS NULL', String(ctx.body.nickname ?? ''));
    if (!target) throw notFound('Player not found.');
    if (target.id === user.id) throw bad('You cannot report yourself.');
    if (!REPORT_REASONS.includes(ctx.body.reason)) throw bad('Select a reason.');
    const matchId = ctx.body.match ? id(ctx.body.match) : null;
    if (matchId && db.get('SELECT COUNT(*) AS n FROM match_players WHERE match_id = ? AND user_id IN (?, ?)', matchId, user.id, target.id).n !== 2) {
      throw bad('Both of you must have played that match.');
    }
    if (db.get("SELECT 1 FROM reports WHERE reporter_id = ? AND target_id = ? AND status = 'open'", user.id, target.id)) throw conflict('You already have a pending report against this player.');
    db.run('INSERT INTO reports (reporter_id, target_id, match_id, reason, details, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      user.id, target.id, matchId, ctx.body.reason, text(ctx.body.details ?? '', { name: 'Details', min: 0, max: 1000 }), now());
    return { ok: true };
  });
  router.get('/api/reports/mine', (ctx) => ({
    reports: db.all(`SELECT r.id, t.nickname AS target, r.reason, r.status, r.resolution, r.created_at AS createdAt
      FROM reports r JOIN users t ON t.id = r.target_id WHERE r.reporter_id = ? ORDER BY r.id DESC LIMIT 20`, need(ctx).id),
  }));

  // --- Result sent by a game server (HMAC). Requires your own plugin on that server.
  router.post('/api/game-server/result', (ctx) => {
    limiter.hit(`webhook:${ctx.ip}`, 60, MINUTE);
    const server = db.get('SELECT * FROM game_servers WHERE id = ? AND enabled = 1', Number(ctx.req.headers['x-server-id']) || 0);
    const timestamp = String(ctx.req.headers['x-timestamp'] ?? '');
    const received = Buffer.from(String(ctx.req.headers['x-signature'] ?? ''), 'hex');
    const expected = createHmac('sha256', server?.webhook_secret ?? 'x').update(`${timestamp}.${ctx.raw}`).digest();
    if (!server || received.length !== 32 || !timingSafeEqual(received, expected) || Math.abs(now() - Number(timestamp)) > 5 * MINUTE) {
      throw unauthorized('Invalid signature.');
    }
    const matchId = id(ctx.body.match);
    if (db.get('SELECT server_id FROM matches WHERE id = ?', matchId)?.server_id !== server.id) throw notFound('Match not found on this server.');
    const stats = (Array.isArray(ctx.body.players) ? ctx.body.players : []).map((p) => ({
      ...p, user_id: db.get('SELECT id FROM users WHERE nickname = ?', String(p?.nickname ?? ''))?.id,
    }));
    results.record(matchId, { scoreA: ctx.body.scoreA, scoreB: ctx.body.scoreB, stats, source: 'server' });
    audit(null, 'Result received from server', `Match ${matchId}`, `${ctx.body.scoreA}-${ctx.body.scoreB}`);
    return { ok: true };
  });

  // --- Administration
  router.get('/api/admin/summary', staff('admin.access', () => ({
    matches: db.get("SELECT COUNT(*) AS n FROM matches WHERE state IN ('waiting_server','live','awaiting_result')").n,
    reports: db.get("SELECT COUNT(*) AS n FROM reports WHERE status = 'open'").n,
    disputes: db.get("SELECT COUNT(*) AS n FROM disputes WHERE status = 'open'").n,
  })));
  router.get('/api/admin/matches', staff('matches.result', ({ user }) => ({
    matches: db.all("SELECT id FROM matches WHERE state IN ('voting','waiting_server','live','awaiting_result') ORDER BY id LIMIT 50").map((m) => views.match(m.id, user)),
  })));
  router.post('/api/admin/matches/:id/result', staff('matches.result', ({ user, params, body }) => {
    const matchId = id(params.id);
    results.assertImpartial(matchId, user);
    const stats = (Array.isArray(body.stats) ? body.stats : []).map((s) => ({ ...s, user_id: db.get('SELECT id FROM users WHERE nickname = ?', String(s?.nickname ?? ''))?.id }));
    results.record(matchId, { scoreA: body.scoreA, scoreB: body.scoreB, forfeit: Boolean(body.forfeit), stats, source: 'staff' });
    audit(user, 'Recorded result', `Match ${matchId}`, `${body.scoreA}-${body.scoreB}${body.forfeit ? ' (W.O.)' : ''}`);
    return views.match(matchId, user);
  }));
  router.post('/api/admin/matches/:id/cancel', staff('matches.cancel', ({ user, params, body }) => {
    const matchId = id(params.id);
    const reason = text(body.reason, { name: 'Reason', min: 3, max: 200 });
    if (!['voting', 'waiting_server', 'live', 'awaiting_result'].includes(db.get('SELECT state FROM matches WHERE id = ?', matchId)?.state)) throw conflict('This match cannot be cancelled.');
    matchmaking.cancel(matchId, reason);
    audit(user, 'Cancelled match', `Match ${matchId}`, reason);
    return views.match(matchId, user);
  }));

  router.get('/api/admin/reports', staff('reports.manage', ({ query }) => ({
    reports: db.all(`SELECT r.id, r.match_id AS matchId, r.reason, r.details, r.status, r.resolution, r.created_at AS createdAt,
        a.nickname AS reporter, t.nickname AS target, h.nickname AS handledBy,
        (SELECT COUNT(*) FROM reports x WHERE x.target_id = r.target_id AND x.status = 'accepted') AS previousAccepted
      FROM reports r JOIN users a ON a.id = r.reporter_id JOIN users t ON t.id = r.target_id LEFT JOIN users h ON h.id = r.handled_by
      WHERE (r.status = 'open') = ? ORDER BY r.id DESC LIMIT 100`, query.get('status') === 'resolved' ? 0 : 1),
  })));
  router.post('/api/admin/reports/:id', staff('reports.manage', ({ user, params, body }) => {
    const report = db.get('SELECT * FROM reports WHERE id = ?', id(params.id));
    if (!report) throw notFound('Report not found.');
    if (report.status !== 'open') throw conflict('This report has already been resolved.');
    if (report.target_id === user.id) throw new ApiError(403, 'forbidden', 'You cannot judge a report against yourself.');
    if (!['accepted', 'rejected'].includes(body.status)) throw bad('Invalid decision.');
    db.run('UPDATE reports SET status = ?, resolution = ?, handled_by = ?, handled_at = ? WHERE id = ?',
      body.status, text(body.resolution, { name: 'Explanation', min: 3, max: 500 }), user.id, now(), report.id);
    audit(user, body.status === 'accepted' ? 'Upheld report' : 'Rejected report', `Report ${report.id}`);
    return { ok: true };
  }));

  router.get('/api/admin/disputes', staff('disputes.manage', ({ query }) => ({
    disputes: db.all(`SELECT d.id, d.match_id AS matchId, d.reason, d.status, d.resolution, d.created_at AS createdAt, u.nickname AS openedBy,
        h.nickname AS handledBy, m.score_a AS scoreA, m.score_b AS scoreB
      FROM disputes d JOIN users u ON u.id = d.opened_by JOIN matches m ON m.id = d.match_id LEFT JOIN users h ON h.id = d.handled_by
      WHERE (d.status = 'open') = ? ORDER BY d.id DESC LIMIT 100`, query.get('status') === 'resolved' ? 0 : 1),
  })));
  router.post('/api/admin/disputes/:id', staff('disputes.manage', ({ user, params, body }) => {
    const resolution = text(body.resolution, { name: 'Explanation', min: 3, max: 500 });
    const matchId = results.resolveDispute(id(params.id), user, { ...body, resolution });
    audit(user, 'Resolved dispute', `Match ${matchId}`, `${body.action}: ${resolution}`);
    return { ok: true };
  }));

  router.get('/api/admin/users', staff('users.ban', ({ query }) => ({
    users: db.all(`SELECT id, nickname, avatar, role, elo, banned_until AS bannedUntil, ban_reason AS banReason, created_at AS createdAt
      FROM users WHERE deleted_at IS NULL AND instr(lower(nickname), lower(?)) > 0 ORDER BY nickname LIMIT 50`, query.get('q') ?? ''),
  })));
  const userAction = (permission, handler) => staff(permission, async (ctx) => {
    const target = db.get('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL', id(ctx.params.id));
    if (!target) throw notFound('Player not found.');
    // Nobody can act on their own account or on an equal or higher role.
    if (target.id === ctx.user.id) throw bad('You cannot do that to your own account.');
    if (['player', 'moderator', 'admin', 'owner'].indexOf(target.role) >= ['player', 'moderator', 'admin', 'owner'].indexOf(ctx.user.role)) {
      throw new ApiError(403, 'forbidden', "This player's role is equal to or higher than yours.");
    }
    const result = await handler(ctx, target);
    realtime.sendMe([target.id]);
    return result ?? { ok: true };
  });
  router.post('/api/admin/users/:id/ban', userAction('users.ban', ({ user, body }, target) => {
    const hours = integer(body.hours, { name: 'Duration (hours)', min: 1, max: 87_600 });
    const reason = text(body.reason, { name: 'Reason', min: 3, max: 200 });
    db.run('UPDATE users SET banned_until = ?, ban_reason = ? WHERE id = ?', now() + hours * 3_600_000, reason, target.id);
    matchmaking.leave(target.id);
    audit(user, 'Suspended player', target.nickname, `${hours} h: ${reason}`);
  }));
  router.post('/api/admin/users/:id/unban', userAction('users.ban', ({ user }, target) => {
    db.run('UPDATE users SET banned_until = NULL, ban_reason = NULL WHERE id = ?', target.id);
    audit(user, 'Lifted suspension', target.nickname);
  }));
  router.post('/api/admin/users/:id/role', userAction('users.role', ({ user, body }, target) => {
    if (!['player', 'moderator', 'admin'].includes(body.role)) throw bad('Invalid role.');
    db.run('UPDATE users SET role = ? WHERE id = ?', body.role, target.id);
    audit(user, 'Changed role', target.nickname, `${target.role} → ${body.role}`);
  }));
  router.post('/api/admin/users/:id/elo', userAction('users.elo', ({ user, body }, target) => {
    const elo = integer(body.elo, { name: 'Elo', min: 100, max: 5000 });
    const reason = text(body.reason, { name: 'Reason', min: 3, max: 200 });
    db.tx(() => results.changeElo(target.id, elo - target.elo, 'Admin adjustment'));
    audit(user, 'Adjusted Elo', target.nickname, `${target.elo} → ${elo}: ${reason}`);
    realtime.broadcastOverview();
  }));
  router.post('/api/admin/users/:id/recovery', userAction('users.recovery', async ({ user }, target) => {
    const recoveryCode = await auth.newRecovery(target.id);
    audit(user, 'Generated recovery code', target.nickname);
    return { recoveryCode };
  }));

  const serverInput = (body) => {
    const host = text(body.host, { name: 'Address', max: 253 });
    if (!/^(?=.*[a-z0-9])[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(host)) throw bad('Address: use an IPv4 or domain, without http:// or a port.');
    if (!ctxAllowPrivate && isPrivateHost(host)) throw bad('Local network address: players would not be able to connect.');
    const password = typeof body.password === 'string' ? body.password.trim() : '';
    if (!/^[A-Za-z0-9_-]{0,32}$/.test(password)) throw bad('Server password: use up to 32 letters, numbers, hyphens or underscores.');
    return { name: text(body.name, { name: 'Name', max: 40 }), host, port: integer(body.port, { name: 'Port', min: 1, max: 65535 }), password, managed: body.managed ? 1 : 0 };
  };
  const ctxAllowPrivate = auth.allowPrivateServers;
  const checkManaged = (s, current = null) => {
    if (s.managed && db.get('SELECT 1 FROM game_servers WHERE managed = 1 AND id <> ?', current?.id ?? 0)) throw conflict('Another server is already set as the game running on this PC.');
    if (current && s.managed !== current.managed && (current.live_password || serverBusy(current.id))) throw conflict('Wait for the current game on this server to end.');
  };
  const serverBusy = (serverId) => db.get("SELECT 1 FROM matches WHERE server_id = ? AND state IN ('waiting_server','live')", serverId);
  router.get('/api/admin/servers', staff('servers.manage', () => ({
    servers: db.all(`SELECT s.*, (SELECT m.id FROM matches m WHERE m.server_id = s.id AND m.state = 'live') AS match_id FROM game_servers s ORDER BY s.id`)
      .map((s) => ({
        id: s.id, name: s.name, host: s.host, port: s.port, password: s.password, enabled: s.enabled, managed: Boolean(s.managed), matchId: s.match_id,
        friendly: s.friendly_map ? { map: s.friendly_map, ...connection(s) } : null,
      })),
    maps: db.all('SELECT id, name FROM maps ORDER BY active DESC, name'),
  })));
  router.post('/api/admin/servers/:id/game', staff('servers.manage', async ({ user, params, body }) => {
    const serverId = id(params.id);
    await hosting.startFriendly(serverId, body.map, body.mode);
    const server = db.get('SELECT * FROM game_servers WHERE id = ?', serverId);
    audit(user, 'Started friendly game', server.name, server.friendly_map);
    return connection(server);
  }));
  router.delete('/api/admin/servers/:id/game', staff('servers.manage', async ({ user, params }) => {
    const locked = await hosting.endFriendly(id(params.id));
    audit(user, 'Ended friendly game', params.id);
    return { locked };
  }));
  router.post('/api/admin/servers', staff('servers.manage', ({ user, body }) => {
    const s = serverInput(body);
    if (body.exposureAccepted !== true) throw bad('Confirm that the address will be visible to players.');
    checkManaged(s);
    const secret = auth.randomToken();
    const { lastInsertRowid } = db.run('INSERT INTO game_servers (name, host, port, password, managed, webhook_secret, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      s.name, s.host, s.port, s.password, s.managed, secret, now());
    audit(user, 'Added server', s.name);
    realtime.broadcastOverview();
    return { id: Number(lastInsertRowid), webhookSecret: secret };
  }));
  router.patch('/api/admin/servers/:id', staff('servers.manage', ({ user, params, body }) => {
    const server = db.get('SELECT * FROM game_servers WHERE id = ?', id(params.id));
    if (!server) throw notFound('Server not found.');
    const s = serverInput({ ...server, ...body });
    if (s.host !== server.host && body.exposureAccepted !== true) throw bad('Confirm that the address will be visible to players.');
    checkManaged(s, server);
    const enabled = body.enabled === undefined ? server.enabled : body.enabled ? 1 : 0;
    db.run('UPDATE game_servers SET name = ?, host = ?, port = ?, password = ?, managed = ?, enabled = ? WHERE id = ?', s.name, s.host, s.port, s.password, s.managed, enabled, server.id);
    audit(user, 'Changed server', s.name, enabled ? 'enabled' : 'disabled');
    realtime.broadcastOverview();
    return { ok: true };
  }));
  router.delete('/api/admin/servers/:id', staff('servers.manage', ({ user, params }) => {
    const server = db.get('SELECT * FROM game_servers WHERE id = ?', id(params.id));
    if (!server) throw notFound('Server not found.');
    if (server.friendly_map || serverBusy(server.id)) throw conflict('A match is in progress on this server.');
    db.run('DELETE FROM game_servers WHERE id = ?', server.id);
    audit(user, 'Removed server', server.name);
    realtime.broadcastOverview();
    return { ok: true };
  }));

  router.get('/api/admin/maps', staff('maps.manage', () => ({ maps: db.all('SELECT id, name, active FROM maps ORDER BY active DESC, name') })));
  router.patch('/api/admin/maps/:id', staff('maps.manage', ({ user, params, body }) => {
    const map = db.get('SELECT * FROM maps WHERE id = ?', params.id);
    if (!map) throw notFound('Map not found.');
    if (!body.active && db.get('SELECT COUNT(*) AS n FROM maps WHERE active = 1 AND id <> ?', map.id).n < 3) throw conflict('Keep at least 3 maps active.');
    db.run('UPDATE maps SET active = ? WHERE id = ?', body.active ? 1 : 0, map.id);
    audit(user, body.active ? 'Enabled map' : 'Disabled map', map.id);
    return { ok: true };
  }));

  router.post('/api/admin/news', staff('news.manage', ({ user, body }) => {
    const title = text(body.title, { name: 'Title', min: 3, max: 100 });
    db.run('INSERT INTO news (title, body, author_id, created_at) VALUES (?, ?, ?, ?)', title, text(body.body, { name: 'Text', min: 3, max: 4000 }), user.id, now());
    audit(user, 'Published news', title);
    realtime.broadcastOverview();
    return { ok: true };
  }));
  router.delete('/api/admin/news/:id', staff('news.manage', ({ user, params }) => {
    const item = db.get('SELECT * FROM news WHERE id = ?', id(params.id));
    if (!item) throw notFound('News item not found.');
    db.run('DELETE FROM news WHERE id = ?', item.id);
    audit(user, 'Removed news', item.title);
    realtime.broadcastOverview();
    return { ok: true };
  }));

  router.get('/api/admin/audit', staff('audit.view', () => ({
    entries: db.all(`SELECT a.id, a.action, a.target, a.details, a.created_at AS createdAt, u.nickname AS actor
      FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.id DESC LIMIT 200`),
  })));
}

export function isPrivateHost(host) {
  const h = host.toLowerCase();
  if (h === 'localhost' || /\.(local|lan|internal|localhost|home\.arpa)$/.test(h) || !h.includes('.')) return true;
  return /^(0|10|127)\.|^192\.168\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h) && /^[\d.]+$/.test(h);
}