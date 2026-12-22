const base = String(window.REBORN_MATCH_CONFIG?.apiUrl ?? '').replace(/\/$/, '');
const KEY = 'rmbr.session';
const PREFS = 'rmbr.preferences';

export const state = { me: null, overview: null, meta: null, connected: false, offset: 0 };
const listeners = new Set();
export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const emit = (type, data) => { for (const fn of [...listeners]) fn(type, data); };

// On another origin (GitHub Pages) the session is a token; on the same origin it is an HttpOnly cookie.
let token = base ? localStorage.getItem(KEY) : null;
function setToken(value) {
  token = value ?? null;
  if (token) localStorage.setItem(KEY, token); else localStorage.removeItem(KEY);
}

export const prefs = { sound: true, notifications: false, motion: true, ...JSON.parse(localStorage.getItem(PREFS) ?? '{}') };
export function savePrefs(patch) {
  Object.assign(prefs, patch);
  localStorage.setItem(PREFS, JSON.stringify(prefs));
  document.documentElement.classList.toggle('no-motion', !prefs.motion);
}

export async function api(method, path, body) {
  let response;
  try {
    response = await fetch(base + path, {
      method, credentials: base ? 'omit' : 'same-origin',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch { throw new Error('Could not reach the server. It may be offline.'); }
  const data = await response.json().catch(() => ({ message: 'Unexpected response from the server.' }));
  if (response.ok) return data;
  if (response.status === 401 && state.me) { setToken(null); setMe(null); }
  throw Object.assign(new Error(data.message ?? 'Unexpected error.'), { status: response.status });
}
export const get = (path) => api('GET', path);
export const post = (path, body = {}) => api('POST', path, body);

export function setMe(me) {
  state.me = me;
  if (me) state.offset = me.serverNow - Date.now();
  emit('me', me);
}
export const serverNow = () => Date.now() + state.offset;

export async function signIn(path, body) {
  const data = await post(path, body);
  setToken(data.token);
  setMe(await get('/api/me'));
  reconnect();
  return data;
}
export async function signOut(path = '/api/auth/logout', body = {}) {
  await post(path, body);
  setToken(null);
  setMe(null);
  reconnect();
}

let ws = null;
let attempts = 0;
let retry = null;
let watching = null;
export function watchMatch(id) {
  watching = id;
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'watch', match: id }));
}
export function connect() {
  clearTimeout(retry);
  const url = new URL(base || location.origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = '/ws';
  const socket = new WebSocket(url);
  ws = socket;
  socket.onopen = () => {
    attempts = 0;
    if (token) socket.send(JSON.stringify({ type: 'auth', token }));
    if (watching) watchMatch(watching);
    state.connected = true;
    emit('connection', true);
  };
  socket.onmessage = (event) => {
    const { type, data } = JSON.parse(event.data);
    if (type === 'me') setMe(data);
    else if (type === 'overview') { state.overview = data; state.offset = data.serverNow - Date.now(); emit('overview', data); }
    else emit(type, data);
  };
  socket.onclose = () => {
    if (ws !== socket) return;
    state.connected = false;
    emit('connection', false);
    retry = setTimeout(connect, Math.min(30_000, 1000 * 2 ** attempts++) + Math.random() * 500);
  };
}
function reconnect() { const old = ws; ws = null; old?.close(); connect(); }

export async function start() {
  savePrefs({});
  const [meta, overview, me] = await Promise.allSettled([get('/api/meta'), get('/api/overview'), get('/api/me')]);
  state.meta = meta.value ?? null;
  state.overview = overview.value ?? null;
  if (me.value) setMe(me.value);
  else if (me.reason?.status === 401) setToken(null);
  connect();
}