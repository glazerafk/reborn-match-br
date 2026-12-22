import { WebSocket } from 'ws';
import { loadConfig } from '../backend/src/config.js';
import { createApp } from '../backend/src/server.js';

export const PASSWORD = 'Test-password-123';
export const NICKS = ['CapivaraZ', 'TucanoAim', 'Pequi_', 'MandacaruX', 'Jabuti', 'AcaiGelado', 'Cuscuz99', 'SabiaHS', 'Pacoca', 'Guarana'];

/** Isolated backend: in-memory database, free port and a clock that can be moved forward. */
export async function startTestServer(options = {}) {
  const clock = { extra: 0 };
  const config = { ...loadConfig({}), databasePath: ':memory:', port: 0, rateLimits: false, tickMs: 50, ...options };
  const app = createApp(config, { now: () => Date.now() + clock.extra });
  const port = await app.listen();
  const base = `http://127.0.0.1:${port}`;
  const request = async (method, path, { token, body, headers = {} } = {}) => {
    const res = await fetch(base + path, {
      method, redirect: 'manual',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = text;
    try { data = JSON.parse(text); } catch { /* non-JSON response */ }
    return { status: res.status, data, headers: res.headers };
  };
  return { app, base, port, clock, request, advance: (ms) => { clock.extra += ms; } };
}

export async function waitFor(condition, description, limitMs = 5000) {
  const end = Date.now() + limitMs;
  while (Date.now() < end) {
    const value = await condition();
    if (value) return value;
    await new Promise((r) => { setTimeout(r, 25); });
  }
  throw new Error(`Timed out: ${description}`);
}

export async function createPlayer(ctx, nickname, { elo, role } = {}) {
  const { status, data } = await ctx.request('POST', '/api/auth/register', { body: { nickname, password: PASSWORD } });
  if (status !== 200) throw new Error(`Sign-up failed: ${JSON.stringify(data)}`);
  const id = ctx.app.db.get('SELECT id FROM users WHERE nickname = ?', nickname).id;
  if (elo) ctx.app.db.run('UPDATE users SET elo = ? WHERE id = ?', elo, id);
  if (role) ctx.app.db.run('UPDATE users SET role = ? WHERE id = ?', role, id);
  const player = { id, nickname, token: data.token, recoveryCode: data.recoveryCode, me: null, notices: 0 };
  player.api = (method, path, body) => ctx.request(method, path, { token: player.token, body });
  return player;
}

export function connect(ctx, player) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${ctx.port}/ws`, { origin: ctx.base });
    player.ws = ws;
    ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: player.token })));
    ws.on('error', reject);
    ws.on('message', (raw) => {
      const { type, data } = JSON.parse(raw.toString());
      if (type === 'me') { player.me = data; resolve(player); }
      if (type === 'match') player.notices++;
    });
  });
}

export async function queueTen(ctx, elos = []) {
  const players = await Promise.all(NICKS.map((nick, i) => createPlayer(ctx, nick, { elo: elos[i] })));
  await Promise.all(players.map((j) => connect(ctx, j)));
  for (const j of players) {
    const { status, data } = await j.api('POST', '/api/queue');
    if (status !== 200) throw new Error(`Queue rejected ${j.nickname}: ${data.message}`);
  }
  const match = ctx.app.db.get('SELECT * FROM matches ORDER BY id DESC LIMIT 1');
  return { players, match };
}

export const addServer = (ctx, admin, extra = {}) => admin.api('POST', '/api/admin/servers', {
  // 203.0.113.0/24 is reserved for documentation (RFC 5737): there is no server here.
  name: 'SP 01', host: '203.0.113.10', port: 27015, password: 'test_password', exposureAccepted: true, ...extra,
});