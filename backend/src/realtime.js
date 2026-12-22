import { WebSocketServer } from 'ws';
import { cookieValue } from './http.js';

const MAX_CONNECTIONS = 1000;

/**
 * /ws channel. The client sends {type:'auth', token} and, optionally, {type:'watch', match}.
 * The server sends 'overview' (public), 'me' (private) and 'match' (a hint to reload the match).
 */
export function createRealtime({ now, graceMs, authenticate, originAllowed, getOverview, getMe }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2048 });
  const lastSeen = new Map();
  const send = (ws, type, data) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type, data })); };
  const connected = (userId) => [...wss.clients].some((ws) => ws.userId === userId && ws.readyState === ws.OPEN);
  let timer = null;

  function login(ws, token) {
    const user = authenticate(token);
    if (!user) return;
    ws.userId = user.id;
    ws.token = token;
    lastSeen.set(user.id, now());
    send(ws, 'me', getMe(user));
  }

  wss.on('connection', (ws, req) => {
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => {});
    ws.on('close', () => { if (ws.userId) lastSeen.set(ws.userId, now()); });
    ws.on('message', (raw) => {
      let message;
      try { message = JSON.parse(raw.toString()); } catch { return; }
      if (message?.type === 'auth') login(ws, message.token);
      if (message?.type === 'watch') ws.watching = Number(message.match) || null;
    });
    login(ws, cookieValue(req, 'csr_session'));
    send(ws, 'overview', getOverview());
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false;
      ws.ping();
    }
  }, 30_000);
  heartbeat.unref();

  return {
    upgrade(req, socket, head) {
      if (!originAllowed(req) || wss.clients.size >= MAX_CONNECTIONS) { socket.destroy(); return; }
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    },
    isOnline(userId) {
      if (connected(userId)) return true;
      const seen = lastSeen.get(userId);
      return seen !== undefined && now() - seen < graceMs;
    },
    onlineCount: () => new Set([...wss.clients].map((ws) => ws.userId).filter(Boolean)).size,
    broadcastOverview() {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        const data = getOverview();
        for (const ws of wss.clients) send(ws, 'overview', data);
      }, 100);
      timer.unref();
    },
    sendMe(userIds) {
      for (const ws of wss.clients) {
        if (!userIds.includes(ws.userId)) continue;
        const user = authenticate(ws.token);
        if (user) send(ws, 'me', getMe(user));
        else ws.close(4001, 'session ended');
      }
    },
    matchChanged(id, userIds) {
      for (const ws of wss.clients) if (ws.watching === id || userIds.includes(ws.userId)) send(ws, 'match', { id });
    },
    close() {
      clearInterval(heartbeat);
      clearTimeout(timer);
      for (const ws of wss.clients) ws.terminate();
      wss.close();
    },
  };
}