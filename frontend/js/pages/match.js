import { get, post, serverNow, state, watchMatch } from '../api.js';
import { action, clock, date, delta, empty, field, form, h, icon, matchRow, modal, pager, player, sectionHead, stateTag, toast } from '../ui.js';
import { reportDialog } from './players.js';

export const load = (id) => get(`/api/matches/${id}`);

export const list = async () => {
  const box = h('div'); const tabs = h('div', { class: 'tabs', role: 'tablist' });
  let filter = 'active'; let page = 1;
  const draw = async () => {
    const data = await get(`/api/matches?filter=${filter}&page=${page}`);
    tabs.replaceChildren(...[['active', 'In progress'], ['finished', 'Finished']].map(([id, label]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(id === filter), onclick: () => { filter = id; page = 1; draw(); } }, label)));
    box.replaceChildren(...(data.matches.length ? data.matches.map(matchRow) : [empty(filter === 'active' ? 'No matches in progress.' : 'No finished matches yet.')]), pager(data, (n) => { page = n; draw(); }) ?? '');
  };
  await draw();
  return { node: h('div', { class: 'stack tight' }, h('h1', {}, 'Matches'), tabs, box), update: (type) => { if (type === 'overview') draw().catch(() => {}); } };
};

const scoreFields = () => h('div', { class: 'row' }, field('Team A', { name: 'scoreA', type: 'number', min: '0', max: '99', required: true }), field('Team B', { name: 'scoreB', type: 'number', min: '0', max: '99', required: true }));

function roster(m, team) {
  const list_ = m.players.filter((p) => p.team === team);
  const hasStats = list_.some((p) => p.kills !== null);
  const finished = m.state === 'finished';
  return h('section', {}, sectionHead(`Team ${team}`, h('span', { class: 'muted small num' }, `Average Elo ${team === 'A' ? m.avgEloA : m.avgEloB}`)),
    h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Player'), h('th', { class: 'r' }, 'Elo'), hasStats && h('th', { class: 'r' }, 'K / D / A'), finished && h('th', { class: 'r' }, 'Change'), state.me && h('th', {}, ''))),
      h('tbody', {}, list_.map((p) => h('tr', { class: p.nickname === state.me?.nickname ? 'me' : '' },
        h('td', {}, h('div', { class: 'row' }, player(p), p.captain && h('span', { class: 'tag' }, 'Captain'))), h('td', { class: 'r' }, p.elo),
        hasStats && h('td', { class: 'r' }, p.kills === null ? '–' : `${p.kills} / ${p.deaths} / ${p.assists}`), finished && h('td', { class: 'r' }, delta(p.eloDelta)),
        state.me && h('td', { class: 'r' }, m.me && p.nickname !== state.me.nickname && h('button', { class: 'btn slim', type: 'button', title: `Report ${p.nickname}`, 'aria-label': `Report ${p.nickname}`, onclick: () => reportDialog(p.nickname, m.id) }, icon('flag')))))))));
}

export const copyLine = (value) => h('div', { class: 'copy' }, h('code', {}, value), action(icon('copy'), async () => { await navigator.clipboard.writeText(value); toast('Copied.'); }, { class: 'btn slim', 'aria-label': 'Copy', title: 'Copy' }));

export const detail = async ({ params: [id] }) => {
  const node = h('div', { class: 'stack' });
  const time = h('span', { class: 'num' });
  let m = null;
  watchMatch(Number(id));

  const send = (path, body) => async () => { m = await post(`/api/matches/${id}/${path}`, body); draw(); };
  const phase = () => {
    if (m.state === 'ready') return empty('Players are accepting the match. Teams appear next.');
    if (m.state === 'voting') return h('section', {}, sectionHead('Map vote', time), h('div', { class: 'votes' }, m.votes.map((v) => {
      const btn = action([h('strong', {}, v.name), h('span', { class: 'muted small' }, `${v.votes} ${v.votes === 1 ? 'vote' : 'votes'}`)], send('vote', { map: v.id }), { class: 'vote', disabled: !m.me });
      btn.setAttribute('aria-pressed', String(m.myVote === v.id));
      return btn;
    })), h('p', { class: 'muted small' }, 'You can change your vote until time runs out. Ties are drawn at random.'));
    if (m.state === 'waiting_server') return empty('Waiting for a free server. The match starts as soon as one is available; otherwise it is cancelled without penalties.');
    if (m.state === 'live' && m.server) return h('section', { class: 'connect' }, h('div', { class: 'section-head' }, h('h2', {}, `Server ${m.server.name}`), h('span', { class: 'muted small' }, 'Visible only to the ten players and staff')),
      h('div', { class: 'row' }, h('a', { class: 'btn primary big', href: m.server.link }, icon('play'), 'Open in Reborn Client')),
      h('p', { class: 'small' }, 'The launcher asks for confirmation before connecting. If the link does not open, paste this command into the game console:'), copyLine(m.server.console));
    if (m.state === 'cancelled') return empty(`Match cancelled. ${m.cancelReason ?? ''}`);
    return null;
  };
  const claims = () => {
    if (!m.claims || !['live', 'awaiting_result'].includes(m.state)) return null;
    const agree = m.claims.length === 2 && m.claims[0].scoreA === m.claims[1].scoreA && m.claims[0].scoreB === m.claims[1].scoreB;
    return h('section', { class: 'stack tight' }, sectionHead('Score reported by captains'), h('p', { class: 'muted' }, 'The report helps staff but does not change Elo. The result only counts once a moderator records it.'),
      m.claims.map((c) => h('p', {}, `Team ${c.team} (${c.nickname}): `, h('strong', { class: 'num' }, `${c.scoreA}-${c.scoreB}`))), m.claims.length === 2 && h('p', { class: agree ? 'pos' : 'neg' }, agree ? 'Both reports match.' : 'The reports differ. Staff will review them.'),
      m.me?.captain && action('Report final score', () => modal('Final score', (close) => form([scoreFields()], 'Send score', async (data) => { m = await post(`/api/matches/${id}/claim`, data); close(); draw(); }, h('button', { class: 'btn', type: 'button', onclick: () => close() }, 'Cancel')))));
  };
  const disputes = () => {
    if (!m.disputes || (!m.disputes.length && !(m.me && m.state === 'finished'))) return null;
    const label = { open: 'Under review', kept: 'Score kept', corrected: 'Score corrected', voided: 'Match voided' };
    return h('section', { class: 'stack tight' }, sectionHead('Disputes'), m.disputes.map((d) => h('div', { class: 'case' }, h('div', { class: 'row' }, h('span', { class: 'tag warn' }, label[d.status]), h('span', { class: 'muted small' }, date(d.createdAt))), h('p', {}, d.reason), d.resolution && h('p', { class: 'muted' }, `Reply: ${d.resolution}`))),
      m.me && m.state === 'finished' && !m.disputes.some((d) => d.status === 'open') && h('div', { class: 'row' }, h('p', { class: 'muted' }, 'Is the score wrong? Dispute it within 48 hours.'), action('Open dispute', () => modal('Open dispute', (close) => form([field('Explain the problem', { name: 'reason', multiline: true, minlength: '10', maxlength: '1000', required: true })], 'Send dispute', async (data) => { m = await post(`/api/matches/${id}/dispute`, data); close(); draw(); }, h('button', { class: 'btn', type: 'button', onclick: () => close() }, 'Cancel'))))));
  };
  const draw = () => {
    const side = (team, avg) => h('div', { class: 'side' }, h('h2', {}, `Team ${team}`), h('span', { class: 'muted small num' }, avg ? `Average Elo ${avg}` : ''), m.me?.team === team && h('span', { class: 'pos small' }, 'Your team'));
    node.replaceChildren(...[
      h('header', { class: 'score-head' }, side('A', m.avgEloA), h('div', { class: 'middle' }, h('h1', { class: m.scoreA === null ? '' : 'score-big' }, m.scoreA === null ? m.map?.name ?? `Match ${m.id}` : `${m.scoreA} : ${m.scoreB}`), m.scoreA !== null && h('span', {}, m.map?.name, m.forfeit ? ' (W.O.)' : ''), stateTag(m.state)), side('B', m.avgEloB)),
      phase(), m.players.length ? h('div', { class: 'teams' }, roster(m, 'A'), roster(m, 'B')) : null, claims(), disputes(),
    ].filter(Boolean));
  };
  const refresh = async () => { m = await load(id); draw(); };
  await refresh();
  const timer = setInterval(() => { time.textContent = m.deadline ? clock(m.deadline - serverNow()) : ''; }, 250);
  return { node, update: (type, data) => { if (type === 'match' && data.id === Number(id)) refresh().catch(() => {}); }, stop: () => clearInterval(timer) };
};
export { scoreFields };