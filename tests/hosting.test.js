import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import test from 'node:test';
import { addServer, createPlayer, queueTen, startTestServer, waitFor } from './helpers.js';

const SECRET = 'rcon-test';
const reply = (id, type, body) => {
  const b = Buffer.alloc(14 + body.length);
  b.writeInt32LE(b.length - 4, 0); b.writeInt32LE(id, 4); b.writeInt32LE(type, 8); b.write(body, 12);
  return b;
};

/** Stands in for the game: speaks Source RCON and remembers its password and commands. */
async function fakeGame() {
  const game = { password: 'initial', commands: [] };
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('data', (data) => {
      const id = data.readInt32LE(4);
      const body = data.toString('utf8', 12, data.readInt32LE(0) + 2);
      if (data.readInt32LE(8) === 3) { socket.write(Buffer.concat([reply(id, 0, ''), reply(body === SECRET ? id : -1, 2, '')])); return; }
      game.commands.push(body);
      const [name, value] = body.split(' ');
      if (name === 'sv_password' && value) game.password = value;
      socket.write(reply(id, 0, body === 'sv_password' ? `"sv_password" = "${game.password}"` : ''));
    });
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  game.port = server.address().port;
  game.close = () => { sockets.forEach((s) => s.destroy()); return new Promise((r) => { server.close(r); }); };
  return game;
}

async function setup(t, options = {}) {
  const game = await fakeGame();
  const ctx = await startTestServer({ rconPort: game.port, rconPassword: SECRET, settleMs: [], ...options });
  t.after(async () => { await ctx.app.close(); await game.close(); });
  const owner = await createPlayer(ctx, 'TestOwner', { role: 'owner' });
  const { data } = await addServer(ctx, owner, { managed: true, password: '' });
  return { ctx, game, owner, serverId: data.id };
}

test('ranked match: gets its own password, which stops working when it ends', async (t) => {
  const { ctx, game, owner } = await setup(t);
  const seen = [];
  const { players, match } = await queueTen(ctx);
  await Promise.all(players.map((p) => p.api('POST', `/api/matches/${match.id}/accept`)));
  await Promise.all(players.map((p) => p.api('POST', `/api/matches/${match.id}/vote`, { map: 'de_train' })));
  const live = await waitFor(async () => { const { data } = await players[0].api('GET', `/api/matches/${match.id}`); return data.server && data; }, 'live match');
  assert.match(game.password, /^[a-z2-9]{14}$/);
  assert.equal(live.server.link, `csreborn://connect/203.0.113.10:27015/${game.password}`);
  assert.ok(game.commands.includes('map de_train'));
  assert.equal((await owner.api('GET', `/api/matches/${match.id}`)).status, 200);
  assert.equal((await ctx.request('GET', `/api/matches/${match.id}`)).data.server, undefined, 'visitors never see the password');
  seen.push(game.password);
  assert.equal((await owner.api('POST', `/api/admin/matches/${match.id}/result`, { scoreA: 16, scoreB: 9 })).status, 200);
  await waitFor(() => game.password !== seen[0], 'password replaced');
  await waitFor(() => ctx.app.db.get('SELECT live_password AS p FROM game_servers').p === null, 'old password forgotten');
});

test('friendly game: new password every time and only for staff', async (t) => {
  const { ctx, game, owner, serverId } = await setup(t);
  const path = `/api/admin/servers/${serverId}/game`;
  const player = await createPlayer(ctx, 'Regular');
  assert.equal((await player.api('POST', path, { map: 'de_mirage', mode: 'wingman' })).status, 403);
  assert.equal((await owner.api('POST', path, { map: 'de_mirage; quit', mode: 'wingman' })).status, 400);
  assert.equal((await owner.api('POST', path, { map: 'de_mirage', mode: 'constructor' })).status, 400);
  const used = new Set();
  for (let i = 0; i < 3; i++) {
    const { status, data } = await owner.api('POST', path, { map: 'de_mirage', mode: 'wingman' });
    assert.equal(status, 200);
    assert.ok(data.console.startsWith(`password ${game.password}; connect `));
    used.add(game.password);
  }
  assert.equal((await owner.api('DELETE', path)).data.locked, true);
  used.add(game.password);
  assert.equal(used.size, 4, 'no password is repeated');
  assert.equal((await owner.api('GET', '/api/admin/servers')).data.servers[0].friendly, null);
});

test('game closed or wrong control password: nothing goes live', async (t) => {
  const { ctx, game, owner, serverId } = await setup(t, { rconPassword: 'wrong' });
  const { status, data } = await owner.api('POST', `/api/admin/servers/${serverId}/game`, { map: 'de_mirage', mode: 'wingman' });
  assert.equal(status, 409);
  assert.match(data.message, /rejected/);
  assert.equal(game.password, 'initial');
  const { players, match } = await queueTen(ctx);
  await Promise.all(players.map((p) => p.api('POST', `/api/matches/${match.id}/accept`)));
  await Promise.all(players.map((p) => p.api('POST', `/api/matches/${match.id}/vote`, { map: 'de_train' })));
  await waitFor(() => ctx.app.db.get('SELECT state, server_id FROM matches WHERE id = ?', match.id).server_id === null, 'server released');
  assert.equal(ctx.app.db.get('SELECT state FROM matches WHERE id = ?', match.id).state, 'waiting_server');
  ctx.advance(601_000);
  await waitFor(() => ctx.app.db.get('SELECT state FROM matches WHERE id = ?', match.id).state === 'cancelled', 'cancelled without a server');
});

test('only one server can be the game on this PC', async (t) => {
  const { ctx, owner } = await setup(t);
  assert.equal((await addServer(ctx, owner, { managed: true })).status, 409);
  assert.equal((await addServer(ctx, owner)).status, 200);
});
