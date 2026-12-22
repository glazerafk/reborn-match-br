import { api, get, post, serverNow, setMe, state } from '../api.js';
import { action, avatar, clock, date, empty, h, icon, matchRow, plural, rank, sectionHead } from '../ui.js';

/** Queue block used on Home and Matchmaking: ten slots that fill in real time. */
function queuePanel() {
  const node = h('section', { class: 'queue', 'aria-label': 'Competitive queue' });
  let known = new Set();
  const draw = () => {
    const { queue, online } = state.overview ?? { queue: { count: 0, players: [] }, online: 0 };
    const me = state.me;
    const slots = Array.from({ length: 10 }, (_, i) => {
      const p = queue.players[i];
      if (!p) return h('div', { class: 'slot' }, h('div', { class: 'hole' }), h('span', {}, 'Open slot'));
      const el = h('div', { class: 'slot filled' }, avatar(p.avatar, 'l'), h('span', {}, p.nickname), h('span', { class: 'num muted' }, p.elo));
      if (known.has(p.nickname)) el.style.animation = 'none';
      return el;
    });
    known = new Set(queue.players.map((p) => p.nickname));
    slots.splice(5, 0, h('div', { class: 'versus num' }, `${Math.min(queue.count, 10)}/10`));

    let status = `${plural(queue.count, 'player', 'players')} in queue, ${online} online`;
    let button;
    if (!me) button = h('a', { class: 'btn primary big', href: '#/register' }, 'Create an account to play');
    else if (me.activeMatch && me.activeMatch.state !== 'ready') { status = 'You have a match in progress'; button = h('a', { class: 'btn primary big', href: `#/match/${me.activeMatch.id}` }, 'Return to match'); }
    else if (me.queuedAt) {
      status = h('span', {}, 'Searching for ', h('span', { class: 'num pos' }, clock(serverNow() - me.queuedAt)), ` · ${plural(queue.count, 'player', 'players')} in queue`);
      button = action([icon('close'), 'Leave queue'], async () => setMe(await api('DELETE', '/api/queue')), { class: 'btn big' });
    } else if (me.bannedUntil) { status = `Account suspended until ${date(me.bannedUntil)}: ${me.banReason}`; button = null; }
    else if (me.cooldownUntil > serverNow()) { status = 'You missed a recent ready check'; button = h('button', { class: 'btn big', type: 'button', disabled: true }, `Wait ${clock(me.cooldownUntil - serverNow())}`); }
    else button = action([icon('play'), 'Join queue'], async () => setMe(await post('/api/queue')), { class: 'btn primary big', disabled: !state.connected });

    node.replaceChildren(h('div', { class: 'queue-top' }, h('div', { class: 'queue-title' }, h('h1', {}, 'Competitive 5v5'), h('p', { class: 'muted' }, status)), button), h('div', { class: 'lineup' }, slots));
  };
  draw();
  const timer = setInterval(() => { if (state.me?.queuedAt || state.me?.cooldownUntil) draw(); }, 1000);
  return { node, draw, stop: () => clearInterval(timer) };
}

export const home = async () => {
  if (!state.overview) state.overview = await get('/api/overview');
  const queue = queuePanel();
  const live = h('div'); const top = h('div'); const news = h('div', { class: 'news' });
  const draw = () => {
    const o = state.overview;
    live.replaceChildren(sectionHead('Matches in progress', h('a', { class: 'small', href: '#/matches' }, 'See all')),
      ...(o.live.length ? o.live.map(matchRow) : [empty('No matches right now. The next one starts when ten players join the queue.')]));
    top.replaceChildren(sectionHead('South American ranking', h('a', { class: 'small', href: '#/ranking' }, 'Full ranking')),
      o.ranking.length ? h('div', { class: 'top-list' }, o.ranking.map((p) => h('a', { href: `#/player/${encodeURIComponent(p.nickname)}` },
        h('b', {}, p.position), h('span', { class: 'player' }, avatar(p.avatar), h('span', {}, p.nickname)), h('span', { class: 'num' }, p.elo)))) : empty('The ranking appears after the first match.'));
    news.replaceChildren(sectionHead('News'), ...(o.news.length ? o.news.map((n) => h('article', {}, h('h3', {}, n.title), h('p', { class: 'muted' }, n.body), h('span', { class: 'muted small' }, `${n.author ?? 'Staff'}, ${date(n.createdAt)}`))) : [empty('No news published.')]));
  };
  draw();
  return {
    node: h('div', { class: 'stack' }, queue.node, h('div', { class: 'split' }, h('div', { class: 'stack' }, live, news), top)),
    update: (type) => { if (['overview', 'me', 'connection'].includes(type)) queue.draw(); if (type === 'overview') draw(); },
    stop: queue.stop,
  };
};

export const matchmaking = async () => {
  if (!state.overview) state.overview = await get('/api/overview');
  const queue = queuePanel();
  const waiting = h('div');
  const draw = () => {
    const o = state.overview;
    waiting.replaceChildren(sectionHead('In queue now'),
      o.queue.players.length ? h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Player'), h('th', {}, 'Rank'), h('th', { class: 'r' }, 'Elo'))),
        h('tbody', {}, o.queue.players.map((p) => h('tr', { class: p.nickname === state.me?.nickname ? 'me' : '' },
          h('td', {}, h('a', { class: 'player', href: `#/player/${encodeURIComponent(p.nickname)}` }, avatar(p.avatar), h('span', {}, p.nickname))), h('td', {}, rank(p.rank)), h('td', { class: 'r' }, p.elo)))))) : empty('The queue is empty. Join and call your team.'),
      ...(o.serversAvailable ? [] : [h('p', { class: 'form-error small' }, 'No active game server. Matches formed now will be cancelled without penalties.')]));
  };
  draw();
  const rules = h('aside', { class: 'panel stack tight' }, h('h2', {}, 'How it works'),
    h('p', {}, 'The queue starts by looking for players within 200 Elo. The range grows by 50 every 15 seconds and is unlimited after 3 minutes.'),
    h('p', {}, 'All ten players must accept. If someone does not, the others return to the queue and keep their wait time.'),
    h('p', {}, 'Teams are split by the smallest average Elo difference. Then everyone votes on the map and gets the server link.'),
    h('p', { class: 'muted small' }, 'Keep this page open: after 45 seconds without a connection, you leave the queue.'));
  return {
    node: h('div', { class: 'stack' }, queue.node, h('div', { class: 'split' }, waiting, rules)),
    update: (type) => { if (['overview', 'me', 'connection'].includes(type)) queue.draw(); if (type === 'overview') draw(); },
    stop: queue.stop,
  };
};