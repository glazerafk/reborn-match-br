import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { WebSocket } from 'ws';
import { addServer, createPlayer, queueTen, PASSWORD, startTestServer } from './helpers.js';

test('account: sign-up, sign-in, recovery and password change', async (t) => {
  const ctx = await startTestServer(); t.after(() => ctx.app.close());
  const j = await createPlayer(ctx, 'Player_BR');
  assert.equal((await ctx.request('POST', '/api/auth/register', { body: { nickname: 'player_br', password: PASSWORD } })).status, 409);
  assert.equal((await ctx.request('POST', '/api/auth/register', { body: { nickname: '<b>hi</b>', password: PASSWORD } })).status, 400);
  assert.equal((await ctx.request('POST', '/api/auth/register', { body: { nickname: 'Shorty', password: '123' } })).status, 400);
  assert.equal((await ctx.request('POST', '/api/auth/login', { body: { nickname: 'Player_BR', password: 'wrong-wrong' } })).status, 401);
  const newPassword = 'Another-pass-456';
  const rec = await ctx.request('POST', '/api/auth/recover', { body: { nickname: 'Player_BR', recovery_code: j.recoveryCode, password: newPassword } });
  assert.equal(rec.status, 200);
  assert.equal((await j.api('GET', '/api/me')).status, 401, 'old sessions are dropped');
  assert.equal((await ctx.request('POST', '/api/auth/recover', { body: { nickname: 'Player_BR', recovery_code: j.recoveryCode, password: newPassword } })).status, 401, 'the code works only once');
  assert.equal((await ctx.request('POST', '/api/auth/login', { body: { nickname: 'player_br', password: newPassword } })).status, 200);
});

test('secrets are stored only as hashes and no IP is written', async (t) => {
  const ctx = await startTestServer(); t.after(() => ctx.app.close());
  const j = await createPlayer(ctx, 'Private');
  const tables = ctx.app.db.all("SELECT name FROM sqlite_master WHERE type = 'table'").map((x) => x.name);
  const dump = JSON.stringify(tables.map((n) => ctx.app.db.all(`SELECT * FROM ${n}`)));
  for (const secret of [PASSWORD, j.token, j.recoveryCode, j.recoveryCode.replaceAll('-', ''), '127.0.0.1']) assert.ok(!dump.includes(secret));
});

test('deleting an account erases the identity', async (t) => {
  const ctx = await startTestServer(); t.after(() => ctx.app.close());
  const j = await createPlayer(ctx, 'Leaving');
  assert.equal((await j.api('POST', '/api/me/delete', { password: 'wrong-wrong' })).status, 400);
  assert.equal((await j.api('POST', '/api/me/delete', { password: PASSWORD })).status, 200);
  assert.equal((await ctx.request('GET', '/api/players/Leaving')).status, 404);
  assert.equal(ctx.app.db.get('SELECT password_hash FROM users WHERE id = ?', j.id).password_hash, null);
});

test('CORS, cookie CSRF and WebSocket origin', async (t) => {
  const ctx = await startTestServer({ frontendOrigins: ['https://sample.github.io'] }); t.after(() => ctx.app.close());
  const ok = await ctx.request('GET', '/api/overview', { headers: { Origin: 'https://sample.github.io' } });
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://sample.github.io');
  assert.equal((await ctx.request('GET', '/api/overview', { headers: { Origin: 'https://malicious.example' } })).headers.get('access-control-allow-origin'), null);

  const sameOrigin = await ctx.request('POST', '/api/auth/register', { body: { nickname: 'WithCookie', password: PASSWORD }, headers: { Origin: ctx.base } });
  assert.equal(sameOrigin.data.token, undefined, 'on the same origin the token is not exposed to JavaScript');
  const cookieHeader = sameOrigin.headers.get('set-cookie');
  assert.match(cookieHeader, /HttpOnly; SameSite=Lax/);
  const Cookie = cookieHeader.split(';')[0];
  assert.equal((await ctx.request('GET', '/api/me', { headers: { Cookie } })).status, 200);
  assert.equal((await ctx.request('PATCH', '/api/me', { body: { avatar: 'bolt' }, headers: { Cookie, Origin: 'https://malicious.example' } })).status, 403);
  assert.equal((await ctx.request('PATCH', '/api/me', { body: { avatar: 'bolt' }, headers: { Cookie, Origin: ctx.base } })).status, 200);

  const refused = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${ctx.port}/ws`, { origin: 'https://malicious.example' });
    ws.on('open', () => resolve(false)); ws.on('error', () => resolve(true));
  });
  assert.ok(refused);
});

test('sign-in attempt limit', async (t) => {
  const ctx = await startTestServer({ rateLimits: true }); t.after(() => ctx.app.close());
  const codes = [];
  for (let i = 0; i < 9; i++) codes.push((await ctx.request('POST', '/api/auth/login', { body: { nickname: 'Target', password: 'x'.repeat(12) } })).status);
  assert.equal(codes[7], 401);
  assert.equal(codes[8], 429);
});

test('files outside the frontend are not served', async (t) => {
  const ctx = await startTestServer(); t.after(() => ctx.app.close());
  for (const target of ['/..%2fpackage.json', '/%2e%2e/.env', '/..%5cpackage.json', '/%00', '/js/']) {
    assert.notEqual((await ctx.request('GET', target)).status, 200, target);
  }
});

test('roles: nobody acts on an equal or higher role', async (t) => {
  const ctx = await startTestServer(); t.after(() => ctx.app.close());
  const owner = await createPlayer(ctx, 'Owner', { role: 'owner' });
  const admin = await createPlayer(ctx, 'Adm', { role: 'admin' });
  const mod = await createPlayer(ctx, 'Mod', { role: 'moderator' });
  const regular = await createPlayer(ctx, 'Regular');
  assert.equal((await admin.api('POST', `/api/admin/users/${owner.id}/ban`, { hours: 1, reason: 'test' })).status, 403);
  assert.equal((await admin.api('POST', `/api/admin/users/${mod.id}/role`, { role: 'admin' })).status, 403);
  assert.equal((await mod.api('POST', `/api/admin/users/${regular.id}/elo`, { elo: 2000, reason: 'test' })).status, 403);
  assert.equal((await regular.api('GET', '/api/admin/summary')).status, 403);
  assert.equal((await ctx.request('GET', '/api/admin/users')).status, 401);
  assert.equal((await mod.api('POST', `/api/admin/users/${regular.id}/ban`, { hours: 1, reason: 'test' })).status, 200);
  assert.equal((await regular.api('POST', '/api/queue')).status, 403);
  assert.equal((await owner.api('POST', `/api/admin/users/${mod.id}/role`, { role: 'admin' })).status, 200);
  assert.ok((await owner.api('GET', '/api/admin/audit')).data.entries.length >= 2);
});

test('server: requires exposure consent and rejects local networks', async (t) => {
  const ctx = await startTestServer(); t.after(() => ctx.app.close());
  const owner = await createPlayer(ctx, 'Owner', { role: 'owner' });
  assert.equal((await addServer(ctx, owner, { exposureAccepted: false })).status, 400);
  assert.equal((await addServer(ctx, owner, { host: '192.168.0.10' })).status, 400);
  assert.equal((await addServer(ctx, owner, { password: 'a"; quit' })).status, 400);
  assert.equal((await addServer(ctx, owner)).status, 200);
});

test('server results require a valid and recent HMAC', async (t) => {
  const ctx = await startTestServer(); t.after(() => ctx.app.close());
  const owner = await createPlayer(ctx, 'Owner', { role: 'owner' });
  const { data: gameServer } = await addServer(ctx, owner);
  const { players, match } = await queueTen(ctx);
  for (const action of ['accept', 'vote']) for (const j of players) await j.api('POST', `/api/matches/${match.id}/${action}`, { map: 'de_train' });
  const body = { match: match.id, scoreA: 19, scoreB: 17, players: [{ nickname: players[0].nickname, kills: 30, deaths: 20, assists: 3, mvps: 5 }] };
  const submit = (secret, ts = Date.now()) => ctx.request('POST', '/api/game-server/result', { body, headers: {
    'X-Server-Id': String(gameServer.id), 'X-Timestamp': String(ts),
    'X-Signature': createHmac('sha256', secret).update(`${ts}.${JSON.stringify(body)}`).digest('hex'),
  } });
  assert.equal((await submit('wrong-secret')).status, 401);
  assert.equal((await submit(gameServer.webhookSecret, Date.now() - 10 * 60_000)).status, 401);
  assert.equal((await submit(gameServer.webhookSecret)).status, 200);
  assert.equal((await submit(gameServer.webhookSecret)).status, 409, 'a resend does not count twice');
  assert.equal((await ctx.request('GET', `/api/players/${players[0].nickname}`)).data.stats.kd, 1.5);
});

test('launcher contract: code sign-in, profile and discarded sensitive data', async (t) => {
  const ctx = await startTestServer(); t.after(() => ctx.app.close());
  const j = await createPlayer(ctx, 'InLauncher');
  const clientHeaders = { 'X-CSReborn-Client': '1', Origin: ctx.base };
  assert.equal((await ctx.request('GET', '/api/launcher/me')).data.authenticated, false);
  const begin = (await ctx.request('POST', '/api/launcher/auth/start', { headers: clientHeaders })).data;
  for (const key of ['code', 'user_code', 'poll_secret', 'auth_url']) assert.equal(typeof begin[key], 'string', key);
  const poll = (secret) => ctx.request('POST', `/api/launcher/auth/poll/${begin.code}`, { headers: { ...clientHeaders, 'X-Launcher-Poll-Secret': secret } });
  assert.equal((await poll('wrong')).status, 410);
  assert.equal((await poll(begin.poll_secret)).data.status, 'pending');
  assert.equal((await ctx.request('POST', '/api/launcher/link', { body: { code: begin.user_code } })).status, 401);
  assert.equal((await j.api('POST', '/api/launcher/link', { code: begin.user_code })).status, 200);
  const end = await poll(begin.poll_secret);
  assert.equal(end.data.status, 'complete');
  assert.equal((await poll(begin.poll_secret)).status, 410, 'the code works only once');
  const Cookie = end.headers.get('set-cookie').split(';')[0];
  assert.ok(Cookie.startsWith('csr_session='));
  const profile = (await ctx.request('GET', '/api/launcher/me', { headers: { Cookie } })).data;
  assert.equal(profile.authenticated, true);
  assert.equal(profile.user.persona_name, 'InLauncher');

  await ctx.request('POST', '/api/launcher/hwid', { body: { hwid_hash: 'HWID-SECRET' }, headers: { Cookie } });
  assert.equal((await ctx.request('POST', '/api/launcher/check-steam-ticket', { body: { ticket_hex: 'TICKET-SECRET' }, headers: { Cookie } })).status, 501);
  const tables = ctx.app.db.all("SELECT name FROM sqlite_master WHERE type = 'table'").map((x) => x.name);
  assert.ok(!JSON.stringify(tables.map((n) => ctx.app.db.all(`SELECT * FROM ${n}`))).includes('SECRET'));
  assert.equal((await ctx.request('GET', '/community')).headers.get('location'), '/#/matchmaking');
});