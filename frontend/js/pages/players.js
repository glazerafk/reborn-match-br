import { get, post, state } from '../api.js';
import { action, avatar, date, delta, empty, field, form, h, icon, modal, pager, player, plural, rank, ROLES, sectionHead, toast } from '../ui.js';

export const ranking = async () => {
  const list = h('div');
  let query = ''; let page = 1; let timer = null; let request = 0;
  const load = async () => {
    const id = ++request;
    const data = await get(`/api/ranking?page=${page}&q=${encodeURIComponent(query)}`);
    if (id !== request) return;
    list.replaceChildren(data.players.length ? h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Position'), h('th', {}, 'Player'), h('th', {}, 'Rank'), h('th', { class: 'r' }, 'Matches'), h('th', { class: 'r' }, 'Wins'), h('th', { class: 'r' }, 'Elo'))),
      h('tbody', {}, data.players.map((p) => h('tr', { class: p.nickname === state.me?.nickname ? 'me' : '' },
        h('td', { class: 'num' }, `#${p.position}`), h('td', {}, player(p)), h('td', {}, rank(p.rank, p.calibrating)), h('td', { class: 'r' }, p.matches), h('td', { class: 'r' }, `${p.winRate}%`), h('td', { class: 'r' }, h('strong', {}, p.elo)))))))
      : empty(query ? 'No player found with that nickname.' : 'The ranking appears after the first finished match.'), pager(data, (n) => { page = n; load(); }) ?? '');
  };
  await load();
  const search = h('input', { type: 'search', placeholder: 'Search nickname', 'aria-label': 'Search nickname', maxlength: '16', oninput: (e) => {
    clearTimeout(timer);
    timer = setTimeout(() => { query = e.target.value.trim(); page = 1; load().catch((error) => toast(error.message, true)); }, 250);
  } });
  const ranks = state.meta?.ranks ?? [];
  return {
    node: h('div', { class: 'stack' }, h('h1', {}, 'South American ranking'), h('div', { class: 'split' }, h('div', { class: 'stack tight' }, search, list),
      h('aside', { class: 'panel' }, h('h2', {}, 'Ranks'), h('div', { class: 'ladder' }, [...ranks].reverse().map((r) => h('div', {}, rank({ ...r, level: ranks.indexOf(r) + 1 }), h('span', { class: 'num muted' }, `${r.min}+`)))),
        h('p', { class: 'muted small' }, 'Everyone starts at 1000 Elo. Your first five matches count as placement.')))),
    update: (type) => { if (type === 'overview' && !query) load().catch(() => {}); },
  };
};

function matchTable(matches) {
  return h('div', { class: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Map'), h('th', {}, 'Result'), h('th', { class: 'r' }, 'Score'), h('th', { class: 'r' }, 'K / D / A'), h('th', { class: 'r' }, 'Elo'), h('th', {}, 'Date'))),
    h('tbody', {}, matches.map((m) => {
      const own = m.team === 'A' ? m.scoreA : m.scoreB; const other = m.team === 'A' ? m.scoreB : m.scoreA;
      const pending = m.state !== 'finished';
      return h('tr', {}, h('td', {}, h('a', { href: `#/match/${m.id}` }, m.map?.name ?? 'Match')),
        h('td', { class: pending ? 'muted' : own > other ? 'pos' : own < other ? 'neg' : '' }, pending ? 'Pending' : own > other ? 'Win' : own < other ? 'Loss' : 'Draw'),
        h('td', { class: 'r' }, pending ? '–' : `${own}-${other}`), h('td', { class: 'r' }, m.kills === null ? '–' : `${m.kills} / ${m.deaths} / ${m.assists}`),
        h('td', { class: 'r' }, pending ? '–' : delta(m.eloDelta)), h('td', { class: 'muted small num' }, date(m.finishedAt ?? m.createdAt)));
    }))));
}
async function historyList(nickname, emptyMessage) {
  const box = h('div');
  const load = async (page) => {
    const data = await get(`/api/players/${encodeURIComponent(nickname)}/matches?page=${page}`);
    box.replaceChildren(data.hidden ? empty('This player keeps their history private.') : data.matches.length ? matchTable(data.matches) : empty(emptyMessage), pager(data, load) ?? '');
  };
  await load(1);
  return box;
}

export function reportDialog(nickname, matchId) {
  modal(`Report ${nickname}`, (close) => form([
    field('Reason', { name: 'reason', options: state.meta.reportReasons }),
    field('What happened', { name: 'details', multiline: true, maxlength: '1000' }, 'Include the round or moment if you know it. Do not send personal data.'),
  ], 'Send report', async (data) => {
    await post('/api/reports', { ...data, nickname, match: matchId });
    close();
    toast('Report sent. Staff will review it.');
  }, h('button', { class: 'btn', type: 'button', onclick: () => close() }, 'Cancel')));
}

export const profile = async ({ params: [nickname] }) => {
  const [p, matches] = await Promise.all([get(`/api/players/${encodeURIComponent(nickname)}`), historyList(nickname, 'No matches played yet.')]);
  const own = state.me?.nickname === p.nickname;
  const s = p.stats;
  const stat = (label, value) => h('div', {}, h('strong', {}, value ?? '–'), h('span', { class: 'muted small' }, label));
  return { node: h('div', { class: 'stack' },
    h('header', { class: 'profile-head' }, avatar(p.avatar, 'xl'),
      h('div', { class: 'who' }, h('div', { class: 'row' }, h('h1', {}, p.nickname), p.role !== 'player' && h('span', { class: 'tag live' }, ROLES[p.role])), rank(p.rank, s.calibrating),
        h('span', { class: 'muted small' }, `Member since ${new Date(p.createdAt).toLocaleDateString('en-GB')}`)),
      h('div', {}, h('div', { class: 'elo' }, p.elo), h('span', { class: 'muted small' }, p.position ? `Elo, #${p.position} in South America` : 'Starting Elo')),
      own ? h('a', { class: 'btn', href: '#/settings' }, 'Edit profile') : state.me && action([icon('flag'), 'Report'], () => reportDialog(p.nickname))),
    h('div', { class: 'stats' }, stat('Matches', s.matches), stat('Wins', s.wins), stat('Losses', s.losses), stat('Draws', s.draws), stat('Win rate', s.winRate === null ? null : `${s.winRate}%`), stat('K/D', s.kd?.toLocaleString('en-GB')), stat('MVPs', s.mvps)),
    h('section', {}, sectionHead('Matches', p.rank.next && h('span', { class: 'muted small' }, `${plural(p.rank.next - p.elo, 'point', 'points')} to the next rank`)), matches)) };
};
export const ownProfile = (ctx) => profile({ ...ctx, params: [state.me.nickname] });

export const history = async () => {
  const [matches, { reports }] = await Promise.all([historyList(state.me.nickname, 'You have not played any matches yet.'), get('/api/reports/mine')]);
  const status = { open: ['Under review', 'warn'], accepted: ['Upheld', 'live'], rejected: ['Rejected', ''] };
  return { node: h('div', { class: 'stack' }, h('h1', {}, 'History'), h('section', {}, sectionHead('Your matches'), matches),
    h('section', {}, sectionHead('Your reports'), reports.length ? h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Player'), h('th', {}, 'Reason'), h('th', {}, 'Status'), h('th', {}, 'Reply'), h('th', {}, 'Date'))),
      h('tbody', {}, reports.map((r) => h('tr', {}, h('td', {}, r.target), h('td', {}, r.reason), h('td', {}, h('span', { class: `tag ${status[r.status][1]}` }, status[r.status][0])), h('td', { class: 'muted' }, r.resolution ?? '–'), h('td', { class: 'muted small num' }, date(r.createdAt))))))) : empty('You have not sent any reports.'))) };
};