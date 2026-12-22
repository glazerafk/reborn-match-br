import { post, prefs, serverNow, signOut, start, state, subscribe, watchMatch } from './api.js';
import { action, avatar, clock, empty, h, icon, modal } from './ui.js';
import * as play from './pages/play.js';
import * as people from './pages/players.js';
import * as match from './pages/match.js';
import * as account from './pages/account.js';
import { admin } from './pages/admin.js';

const ROUTES = [
  [/^\/$/, play.home, 'Home'], [/^\/matchmaking$/, play.matchmaking, 'Matchmaking'], [/^\/matches$/, match.list, 'Matches'],
  [/^\/match\/(\d+)$/, match.detail, 'Match'], [/^\/ranking$/, people.ranking, 'Ranking'], [/^\/player\/([^/]+)$/, people.profile, 'Player'],
  [/^\/profile$/, people.ownProfile, 'Profile', true], [/^\/history$/, people.history, 'History', true], [/^\/admin$/, admin, 'Admin', true],
  [/^\/settings$/, account.settings, 'Settings', true], [/^\/login$/, account.login, 'Sign in'], [/^\/register$/, account.register, 'Create account'],
  [/^\/recover$/, account.recover, 'Recover account'], [/^\/link$/, account.link, 'Connect launcher', true], [/^\/privacy$/, account.privacy, 'Privacy'],
];
const root = document.getElementById('content');
const parse = () => {
  const [path, query = ''] = (location.hash.slice(1) || '/').split('?');
  return { path, query: new URLSearchParams(query) };
};
let current = null;
let visit = 0;

export const go = (path) => { if (location.hash === `#${path}`) route(); else location.hash = path; };

async function route() {
  const { path, query } = parse();
  const id = ++visit;
  current?.stop?.();
  current = null;
  watchMatch(null);
  drawTop();
  const found = ROUTES.find(([pattern]) => pattern.test(path));
  document.title = found ? `${found[2]} · Reborn Match BR` : 'Reborn Match BR';
  if (!found) { root.replaceChildren(empty('This page does not exist.', h('a', { class: 'btn', href: '#/' }, 'Go to home'))); return; }
  const [pattern, page, , restricted] = found;
  if (restricted && !state.me) {
    const target = location.hash.slice(1);
    root.replaceChildren(account.login({ next: target }).node);
    return;
  }
  try {
    const view = await page({ params: pattern.exec(path).slice(1).map(decodeURIComponent), query, go });
    if (id !== visit) { view.stop?.(); return; }
    current = view;
    root.replaceChildren(view.node);
    window.scrollTo(0, 0);
  } catch (error) {
    if (id === visit) root.replaceChildren(empty(error.message, h('button', { class: 'btn', type: 'button', onclick: route }, 'Try again')));
  }
}

function brand() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '3 4 26 24'); svg.setAttribute('aria-hidden', 'true');
  for (const [d, color] of [['M5 6l8 10-8 10', '#e9eeea'], ['M27 6l-8 10 8 10', '#35d873']]) {
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', d); p.setAttribute('fill', 'none'); p.setAttribute('stroke', color); p.setAttribute('stroke-width', '3.6');
    svg.append(p);
  }
  return h('a', { class: 'brand', href: '#/' }, svg, h('span', {}, 'Reborn Match ', h('b', {}, 'BR')));
}

function drawTop() {
  const { path } = parse();
  const me = state.me;
  const links = [['/', 'Home'], ['/matchmaking', 'Matchmaking'], ['/matches', 'Matches'], ['/ranking', 'Ranking'],
    ...(me ? [['/profile', 'Profile'], ['/history', 'History']] : []),
    ...(me?.permissions.includes('admin.access') ? [['/admin', 'Admin']] : []),
    ...(me ? [['/settings', 'Settings']] : [])];
  document.getElementById('topbar').replaceChildren(brand(),
    h('nav', { class: 'nav', 'aria-label': 'Main' }, links.map(([to, label]) => h('a', { href: `#${to}`, 'aria-current': path === to ? 'page' : null }, label))),
    h('div', { class: 'account' }, me ? [
      h('a', { class: 'player', href: '#/profile' }, avatar(me.avatar), h('span', {}, me.nickname)),
      h('span', { class: 'num muted hide-s' }, `${me.elo}`),
      action(icon('logout'), async () => { await signOut(); go('/'); }, { class: 'btn slim', 'aria-label': 'Sign out', title: 'Sign out' }),
    ] : [h('a', { class: 'btn slim', href: '#/login' }, 'Sign in'), h('a', { class: 'btn slim primary', href: '#/register' }, 'Create account')]));
}

// --- Match found: shown on any page
let found = null;
function beep() {
  if (!prefs.sound) return;
  try {
    const audio = new AudioContext();
    [0, 0.18, 0.36].forEach((at, i) => {
      const osc = audio.createOscillator(); const gain = audio.createGain();
      osc.frequency.value = [520, 660, 880][i];
      gain.gain.setValueAtTime(0.12, audio.currentTime + at); gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + at + 0.16);
      osc.connect(gain).connect(audio.destination); osc.start(audio.currentTime + at); osc.stop(audio.currentTime + at + 0.17);
    });
    setTimeout(() => audio.close(), 1000);
  } catch { /* browser without audio */ }
}

function closeFound() { if (!found) return; clearInterval(found.timer); found.close(); found = null; route(); }

async function checkFound() {
  const active = state.me?.activeMatch;
  if (active?.state !== 'ready') {
    const had = found;
    closeFound();
    if (had && active) go(`/match/${active.id}`);
    return;
  }
  if (found?.id !== active.id) {
    if (found) { clearInterval(found.timer); found.close(); }
    const time = h('div', { class: 'countdown' });
    const pips = h('div', { class: 'pips', role: 'img' });
    const buttons = h('div', { class: 'row' });
    const ui = modal('Match found', () => h('div', { class: 'form' }, time, pips, h('p', { class: 'muted' }, 'Declining or letting the timer run out blocks you from the queue for a few minutes.'), buttons), { className: 'found', locked: true });
    const tick = () => { time.textContent = clock(active.deadline - serverNow()); };
    tick();
    found = { id: active.id, close: ui.close, pips, buttons, timer: setInterval(tick, 250) };
    beep();
    if (prefs.notifications && document.hidden && Notification.permission === 'granted') new Notification('Match found', { body: 'Accept to play.', icon: 'assets/logo.svg' });
    document.title = 'Match found!';
  }
  updateFound(await match.load(active.id));
}
function updateFound(m) {
  if (!found || found.id !== m.id || m.state !== 'ready') return;
  found.pips.setAttribute('aria-label', `${m.accepted} of ${m.total} accepted`);
  found.pips.replaceChildren(...Array.from({ length: m.total }, (_, i) => h('i', { class: i < m.accepted ? 'on' : '' })));
  found.buttons.replaceChildren(...(m.me.accepted ? [h('p', {}, `Accepted. ${m.accepted} of ${m.total} players ready.`)] : [
    action('Accept', async () => updateFound(await post(`/api/matches/${m.id}/accept`)), { class: 'btn primary big', autofocus: true }),
    action('Decline', () => post(`/api/matches/${m.id}/decline`), { class: 'btn danger' }),
  ]));
}

const notice = document.getElementById('notice');
subscribe((type, data) => {
  if (type === 'me') { drawTop(); checkFound().catch(() => {}); }
  if (type === 'connection') {
    notice.hidden = data;
    notice.textContent = 'No connection to the server. Trying to reconnect…';
  }
  if (type === 'match' && found?.id === data.id) match.load(data.id).then(updateFound).catch(() => {});
  current?.update?.(type, data);
});

window.addEventListener('hashchange', route);
await start();
await route();