import { createServer } from 'node:http';
import path from 'node:path';
import { createAuth, randomToken, SESSION_MS } from './auth.js';
import { ROOT } from './config.js';
import { openDatabase } from './db.js';
import { ApiError, notFound } from './errors.js';
import { assertCookieWrite, cookieValue, createRateLimiter, createRouter, isSameOrigin, parseJson, readRaw, SECURITY_HEADERS, sendJson, serveStatic } from './http.js';
import { createHosting } from './hosting.js';
import { createMatchmaking } from './matchmaking.js';
import { createGameServer } from './rcon.js';
import { createRealtime } from './realtime.js';
import { createResults } from './results.js';
import { registerRoutes } from './routes.js';
import { createViews } from './views.js';
import { discardSensitive, launcherRedirect, registerLauncherRoutes } from '../../integration/launcher.js';

const FRONTEND = path.join(ROOT, 'frontend');
// No 'unsafe-inline': every script and style comes from our own files.
const CSP = "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

export function createApp(config, { now = Date.now, log = console.error } = {}) {
  const db = openDatabase(config.databasePath);
  const auth = { ...createAuth({ db, now }), randomToken, allowPrivateServers: config.allowPrivateServers };
  const limiter = createRateLimiter({ enabled: config.rateLimits, now });
  let views;

  const realtime = createRealtime({
    now,
    graceMs: config.offlineGraceSeconds * 1000,
    authenticate: (token) => auth.userFromToken(token),
    originAllowed: (req) => isSameOrigin(req) || config.frontendOrigins.includes(req.headers.origin),
    getOverview: () => views.overview(),
    getMe: (user) => views.me(user),
  });
  const notify = (topic, matchId, userIds) => {
    if (topic === 'match') { realtime.matchChanged(matchId, userIds); realtime.sendMe(userIds); }
    realtime.broadcastOverview();
  };
  const hosting = createHosting({ db, now, gameServer: createGameServer(config), onMatchReady: (matchId, serverId) => matchmaking.serverReady(matchId, serverId) });
  const matchmaking = createMatchmaking({ db, config, now, hosting, isOnline: realtime.isOnline, notify });
  const results = createResults({ db, now, notify });
  views = createViews({ db, now, matchmaking, onlineCount: realtime.onlineCount });

  const router = createRouter();
  registerRoutes(router, { db, now, auth, matchmaking, hosting, results, views, limiter, realtime });
  registerLauncherRoutes(router, { db, now, auth, limiter, onlineCount: realtime.onlineCount });

  // A queue from a previous run is no longer valid: nobody is connected.
  db.run('DELETE FROM queue');
  db.run("UPDATE matches SET server_id = NULL WHERE state = 'waiting_server'");

  function cors(req) {
    const { origin } = req.headers;
    if (!origin || !config.frontendOrigins.includes(origin)) return {};
    return {
      'Access-Control-Allow-Origin': origin, Vary: 'Origin',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE', 'Access-Control-Max-Age': '600',
    };
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    const headers = cors(req);
    if (req.method === 'OPTIONS') { res.writeHead(204, headers); res.end(); return; }

    const discarded = discardSensitive(req.method, url.pathname);
    if (discarded) { req.resume(); sendJson(res, discarded.status, discarded.body); return; }

    const found = router.find(req.method, url.pathname);
    if (!found) {
      if (req.method !== 'GET' || url.pathname.startsWith('/api/')) throw notFound('Route not found.');
      const target = launcherRedirect(url.pathname);
      if (target) { res.writeHead(302, { Location: target, ...SECURITY_HEADERS }); res.end(); return; }
      if (url.pathname === '/config.js') {
        // Served by the backend itself (launcher or local test): the API is on the same origin.
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
        res.end("window.REBORN_MATCH_CONFIG = { apiUrl: '' };\n");
        return;
      }
      if (url.pathname === '/') res.setHeader('Content-Security-Policy', CSP);
      if (!(await serveStatic(FRONTEND, decodeURIComponent(url.pathname), res))) throw notFound('Page not found.');
      return;
    }

    const secure = req.headers['x-forwarded-proto'] === 'https';
    const bearer = /^Bearer ([\w-]{20,100})$/.exec(req.headers.authorization ?? '')?.[1];
    const cookie = cookieValue(req, 'csr_session');
    let token = bearer ?? null;
    if (!token && cookie) { assertCookieWrite(req); token = cookie; }
    const setCookie = (value, maxAge) => {
      headers['Set-Cookie'] = `csr_session=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
    };

    const raw = ['POST', 'PATCH', 'DELETE'].includes(req.method) ? await readRaw(req) : '';
    const result = await found.handler({
      req, raw,
      body: parseJson(raw),
      params: found.params,
      query: url.searchParams,
      user: auth.userFromToken(token),
      ip: (config.trustCloudflare && req.headers['cf-connecting-ip']) || req.socket.remoteAddress,
      publicUrl: config.publicUrl || `${secure ? 'https' : 'http'}://${req.headers.host}`,
      startSession(userId, kind = 'web') {
        const created = auth.createSession(userId, kind);
        // Same origin uses an HttpOnly cookie; GitHub Pages, on another origin, receives the token.
        if (kind === 'launcher' || isSameOrigin(req)) { setCookie(created, SESSION_MS / 1000); return {}; }
        return { token: created };
      },
      endSession() { auth.logout(token); setCookie('', 0); },
    });
    sendJson(res, 200, result, headers);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      const known = error instanceof ApiError;
      if (!known) log('Internal error:', error.message);
      if (res.headersSent) { res.destroy(); return; }
      sendJson(res, known ? error.status : 500, { error: known ? error.code : 'internal_error', message: known ? error.message : 'Internal error. Try again.' }, cors(req));
    });
  });
  server.on('upgrade', (req, socket, head) => {
    if (new URL(req.url, 'http://internal').pathname === '/ws') realtime.upgrade(req, socket, head);
    else socket.destroy();
  });

  const guarded = (fn) => () => { try { fn(); } catch (error) { log('Background task error:', error.message); } };
  const timers = [
    setInterval(guarded(() => { matchmaking.tick(); hosting.tick(); }), config.tickMs),
    setInterval(guarded(() => { auth.cleanup(); limiter.sweep(); }), 60_000),
  ];

  return {
    db, auth, matchmaking, results, views,
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.port, config.host, () => resolve(server.address().port));
    }),
    async close() {
      timers.forEach(clearInterval);
      hosting.stop();
      realtime.close();
      server.closeAllConnections();
      await new Promise((resolve) => { server.close(resolve); });
      db.close();
    },
  };
}