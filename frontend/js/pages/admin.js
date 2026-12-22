import { api, get, post, state } from '../api.js';
import { action, checkbox, date, empty, field, form, h, modal, player, recoveryDialog, ROLES, stateTag, toast } from '../ui.js';
import { copyLine, scoreFields } from './match.js';

const cancelButton = (close) => h('button', { class: 'btn', type: 'button', onclick: () => close() }, 'Cancel');
const ask = (title, fields, submit, run) => modal(title, (close) => form(fields, submit, async (data) => { await run(data); close(); }, cancelButton(close)));
const table = (head, rows) => h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, head.map((t) => h('th', {}, t)))), h('tbody', {}, rows)));
const reasonField = (label = 'Explanation') => field(label, { name: 'resolution', multiline: true, required: true, minlength: '3', maxlength: '500' });

async function matches(redraw) {
  const { matches: list } = await get('/api/admin/matches');
  if (!list.length) return empty('No matches waiting for staff.');
  return h('div', {}, list.map((m) => {
    const claims = m.claims.map((c) => `Team ${c.team}: ${c.scoreA}-${c.scoreB}`).join(' · ');
    return h('article', { class: 'case' }, h('div', { class: 'row' }, h('h3', {}, h('a', { href: `#/match/${m.id}` }, `Match ${m.id}${m.map ? `, ${m.map.name}` : ''}`)), stateTag(m.state)),
      h('p', { class: 'muted' }, claims ? `Captain reports: ${claims}` : 'No captain has reported the score.'),
      h('div', { class: 'row' }, ['live', 'awaiting_result'].includes(m.state) && action('Record result', () => resultDialog(m, redraw), { class: 'btn primary' }),
        state.me.permissions.includes('matches.cancel') && action('Cancel match', () => ask('Cancel match', [h('p', { class: 'muted' }, 'No player gains or loses Elo.'), field('Reason', { name: 'reason', required: true, minlength: '3', maxlength: '200' })], 'Cancel match', async (d) => { await post(`/api/admin/matches/${m.id}/cancel`, d); redraw(); }), { class: 'btn danger' })));
  }));
}
function resultDialog(m, redraw) {
  const rows = m.players.map((p) => h('tr', { 'data-nick': p.nickname }, h('td', {}, `${p.team} · ${p.nickname}`), ['kills', 'deaths', 'assists', 'mvps'].map((k) => h('td', {}, h('input', { type: 'number', min: '0', max: '200', 'data-key': k, 'aria-label': `${k} of ${p.nickname}` })))));
  ask(`Result of match ${m.id}`, [scoreFields(), checkbox('forfeit', 'Won by forfeit or surrender'),
    h('details', {}, h('summary', {}, 'Stats (optional)'), table(['Player', 'K', 'D', 'A', 'MVP'], rows))], 'Record result', async (data) => {
    const stats = rows.map((row) => ({ nickname: row.dataset.nick, ...Object.fromEntries([...row.querySelectorAll('input')].map((i) => [i.dataset.key, i.valueAsNumber])) }))
      .filter((s) => !Number.isNaN(s.kills) || !Number.isNaN(s.deaths)).map((s) => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, Number.isNaN(v) ? 0 : v])));
    await post(`/api/admin/matches/${m.id}/result`, { scoreA: data.scoreA, scoreB: data.scoreB, forfeit: data.forfeit, stats });
    toast('Result recorded and Elo updated.');
    redraw();
  });
}

const openOrClosed = (load) => async (redraw) => {
  const box = h('div');
  const draw = async (status) => box.replaceChildren(h('div', { class: 'row' }, ['open', 'resolved'].map((s) => h('button', { class: 'btn slim', type: 'button', disabled: s === status, onclick: () => draw(s) }, s === 'open' ? 'Open' : 'Resolved'))), await load(status, () => { draw(status); redraw(true); }));
  await draw('open');
  return box;
};
const reports = openOrClosed(async (status, redraw) => {
  const { reports: list } = await get(`/api/admin/reports?status=${status}`);
  if (!list.length) return empty('No reports here.');
  const decide = (r, value, title) => action(title, () => ask(`${title}: ${r.target}`, [reasonField('Reply to the reporter')], title, async (d) => { await post(`/api/admin/reports/${r.id}`, { ...d, status: value }); redraw(); }));
  return h('div', {}, list.map((r) => h('article', { class: 'case' }, h('div', { class: 'row' }, h('h3', {}, h('a', { href: `#/player/${encodeURIComponent(r.target)}` }, r.target)), h('span', { class: 'tag warn' }, r.reason), r.previousAccepted > 0 && h('span', { class: 'tag bad' }, `${r.previousAccepted} upheld`)),
    h('p', {}, r.details || 'No details.'), h('p', { class: 'muted small' }, `By ${r.reporter}, ${date(r.createdAt)}`, r.matchId && [' · ', h('a', { href: `#/match/${r.matchId}` }, `match ${r.matchId}`)]),
    r.status === 'open' ? h('div', { class: 'row' }, decide(r, 'accepted', 'Uphold'), decide(r, 'rejected', 'Reject')) : h('p', { class: 'muted' }, `${r.status === 'accepted' ? 'Upheld' : 'Rejected'} by ${r.handledBy}: ${r.resolution}`))));
});
const disputes = openOrClosed(async (status, redraw) => {
  const { disputes: list } = await get(`/api/admin/disputes?status=${status}`);
  if (!list.length) return empty('No disputes here.');
  const label = { kept: 'Score kept', corrected: 'Score corrected', voided: 'Match voided' };
  const decide = (d, kind, title, fields = []) => action(title, () => ask(`${title} (match ${d.matchId})`, [...fields, reasonField()], title, async (data) => { await post(`/api/admin/disputes/${d.id}`, { ...data, action: kind }); redraw(); }));
  return h('div', {}, list.map((d) => h('article', { class: 'case' }, h('h3', {}, h('a', { href: `#/match/${d.matchId}` }, `Match ${d.matchId}`), d.scoreA !== null && ` · ${d.scoreA}-${d.scoreB}`), h('p', {}, d.reason), h('p', { class: 'muted small' }, `By ${d.openedBy}, ${date(d.createdAt)}`),
    d.status === 'open' ? h('div', { class: 'row' }, decide(d, 'keep', 'Keep score'), decide(d, 'correct', 'Correct score', [scoreFields(), checkbox('forfeit', 'Won by forfeit')]), decide(d, 'void', 'Void match')) : h('p', { class: 'muted' }, `${label[d.status]} by ${d.handledBy}: ${d.resolution}`))));
});

async function users() {
  const box = h('div'); let query = ''; let timer = null;
  const has = (p) => state.me.permissions.includes(p);
  const levels = Object.keys(ROLES);
  const draw = async () => {
    const { users: list } = await get(`/api/admin/users?q=${encodeURIComponent(query)}`);
    const run = (u, path) => async (data = {}) => { const result = await post(`/api/admin/users/${u.id}/${path}`, data); draw(); return result; };
    box.replaceChildren(list.length ? table(['Player', 'Role', 'Elo', 'Status', 'Actions'], list.map((u) => {
      const editable = u.nickname !== state.me.nickname && levels.indexOf(u.role) < levels.indexOf(state.me.role);
      const banned = u.bannedUntil > Date.now();
      return h('tr', {}, h('td', {}, player(u)), h('td', {}, ROLES[u.role]), h('td', { class: 'num' }, u.elo), h('td', {}, banned ? h('span', { class: 'tag bad', title: u.banReason }, `Suspended until ${date(u.bannedUntil)}`) : h('span', { class: 'muted' }, 'Active')),
        h('td', {}, editable && h('div', { class: 'row' },
          banned ? action('Lift suspension', run(u, 'unban'), { class: 'btn slim' }) : action('Suspend', () => ask(`Suspend ${u.nickname}`, [field('Duration in hours', { name: 'hours', type: 'number', min: '1', max: '87600', value: '24', required: true }), field('Reason', { name: 'reason', required: true, minlength: '3', maxlength: '200' })], 'Suspend', run(u, 'ban')), { class: 'btn slim danger' }),
          has('users.elo') && action('Elo', () => ask(`Adjust Elo of ${u.nickname}`, [field('New Elo', { name: 'elo', type: 'number', min: '100', max: '5000', value: String(u.elo), required: true }), field('Reason', { name: 'reason', required: true, minlength: '3', maxlength: '200' })], 'Adjust', run(u, 'elo')), { class: 'btn slim' }),
          has('users.role') && action('Role', () => ask(`Role of ${u.nickname}`, [field('Role', { name: 'role', options: ['player', 'moderator', 'admin'].map((r) => [r, ROLES[r]]) })], 'Save', run(u, 'role')), { class: 'btn slim' }),
          has('users.recovery') && action('Recovery', () => ask(`New code for ${u.nickname}`, [h('p', { class: 'muted' }, "Confirm the player's identity first. Anyone with the code can take over the account.")], 'Generate code', async () => { const { recoveryCode } = await run(u, 'recovery')(); recoveryDialog(recoveryCode); }), { class: 'btn slim' }))));
    })) : empty('No players found.'));
  };
  await draw();
  return h('div', { class: 'stack tight' }, h('input', { type: 'search', placeholder: 'Search nickname', 'aria-label': 'Search nickname', oninput: (e) => { clearTimeout(timer); timer = setTimeout(() => { query = e.target.value.trim(); draw(); }, 250); } }), box);
}

const inviteDialog = (game) => modal('Game ready', (close) => h('div', { class: 'form' },
  h('p', {}, 'Send this to whoever will play. The password works only for this game.'), copyLine(game.console), copyLine(game.link),
  h('p', { class: 'muted small' }, 'The map takes a few seconds to load. Reborn Client opens the link; the first line goes in the game console.'),
  h('button', { class: 'btn primary', type: 'button', onclick: () => close() }, 'Close')));

async function servers(redraw) {
  const { servers: list, maps: pool } = await get('/api/admin/servers');
  const newGame = (s) => ask('New friendly game', [
    field('Mode', { name: 'mode', options: [['wingman', '1v1 or 2v2'], ['competitive', '5v5']] }), field('Map', { name: 'map', options: pool.map((m) => [m.id, m.name]) }),
    h('p', { class: 'muted small' }, 'A new password is created and whoever is on the server is disconnected. Friendly games do not change Elo.')], 'Create game', async (d) => { const game = await post(`/api/admin/servers/${s.id}/game`, d); redraw(); inviteDialog(game); });
  const gameButtons = (s) => !s.managed || s.matchId ? null : s.friendly
    ? [action('Invite', () => inviteDialog(s.friendly), { class: 'btn slim primary' }), action('End game', async () => { const { locked } = await api('DELETE', `/api/admin/servers/${s.id}/game`); redraw(); toast(locked ? 'Game ended. That password no longer works.' : 'Game ended. The game on this PC is closed.'); }, { class: 'btn slim' })]
    : action('New game', () => newGame(s), { class: 'btn slim primary' });
  const fields = (s = {}) => [field('Name', { name: 'name', value: s.name ?? '', maxlength: '40', required: true, placeholder: 'SP 01' }),
    h('div', { class: 'row' }, field('Address', { name: 'host', value: s.host ?? '', required: true, placeholder: 'game.example.com' }), field('Port', { name: 'port', type: 'number', min: '1', max: '65535', value: String(s.port ?? 27015), required: true })),
    field('Server password', { name: 'password', value: s.password ?? '', maxlength: '32', pattern: '[A-Za-z0-9_\\-]*', autocomplete: 'off' }, 'Ignored when the option below is on.'),
    checkbox('managed', 'This is the game running on this PC. Create a new password for every game.', Boolean(s.managed)),
    checkbox('exposureAccepted', 'I understand that players will see this address and that it is not my home IP.')];
  return h('div', { class: 'stack tight' }, h('p', { class: 'muted' }, "Every connected player can see the game server's IP, even when you use a domain. Use a rented server or a tunnel address, never your home IP."),
    h('div', {}, action('Add server', () => ask('Add server', fields(), 'Add', async (d) => { const { webhookSecret } = await post('/api/admin/servers', d); redraw(); modal('Key for automatic results', (close) => h('div', { class: 'form' }, h('p', { class: 'muted' }, 'Only needed if you install a plugin on the server that sends results. It will not be shown again.'), h('div', { class: 'secret' }, webhookSecret), h('button', { class: 'btn primary', type: 'button', onclick: () => close() }, 'Close'))); }), { class: 'btn primary' })),
    list.length ? table(['Name', 'Address', 'Status', 'Actions'], list.map((s) => h('tr', {}, h('td', {}, s.name), h('td', {}, h('code', {}, `${s.host}:${s.port}`)), h('td', {}, s.matchId ? h('a', { href: `#/match/${s.matchId}` }, `Match ${s.matchId}`) : s.friendly ? 'Friendly game' : s.enabled ? 'Free' : h('span', { class: 'muted' }, 'Disabled')),
      h('td', {}, h('div', { class: 'row' }, gameButtons(s), action('Edit', () => ask(`Edit ${s.name}`, fields(s), 'Save', async (d) => { await api('PATCH', `/api/admin/servers/${s.id}`, d); redraw(); }), { class: 'btn slim' }), action(s.enabled ? 'Disable' : 'Enable', async () => { await api('PATCH', `/api/admin/servers/${s.id}`, { enabled: !s.enabled }); redraw(); }, { class: 'btn slim' }),
        action('Remove', () => ask(`Remove ${s.name}`, [h('p', {}, 'The server leaves the list. Past matches are kept.')], 'Remove', async () => { await api('DELETE', `/api/admin/servers/${s.id}`); redraw(); }), { class: 'btn slim danger' })))))) : empty('No servers added. Without an active server, matches are cancelled after the vote.'));
}
async function maps(redraw) {
  const { maps: list } = await get('/api/admin/maps');
  return h('div', { class: 'form' }, h('p', { class: 'muted' }, 'Active maps are available in the vote. Keep at least three.'), list.map((m) => checkbox(m.id, `${m.name} (${m.id})`, Boolean(m.active), async (e) => {
    try { await api('PATCH', `/api/admin/maps/${m.id}`, { active: e.target.checked }); } catch (error) { toast(error.message, true); redraw(); }
  })));
}
async function news(redraw) {
  const { news: list } = await get('/api/overview');
  return h('div', { class: 'stack' }, form([field('Title', { name: 'title', required: true, minlength: '3', maxlength: '100' }), field('Text', { name: 'body', multiline: true, required: true, minlength: '3', maxlength: '4000' })], 'Publish', async (d) => { await post('/api/admin/news', d); toast('News published.'); redraw(); }),
    h('div', {}, list.map((n) => h('article', { class: 'case' }, h('h3', {}, n.title), h('p', { class: 'muted small' }, date(n.createdAt)), h('div', {}, action('Remove', () => ask('Remove news', [h('p', {}, n.title)], 'Remove', async () => { await api('DELETE', `/api/admin/news/${n.id}`); redraw(); }), { class: 'btn slim danger' }))))));
}
async function audit() {
  const { entries } = await get('/api/admin/audit');
  return entries.length ? table(['Date', 'Who', 'Action', 'Target', 'Details'], entries.map((e) => h('tr', {}, h('td', { class: 'muted small num' }, date(e.createdAt)), h('td', {}, e.actor ?? 'System'), h('td', {}, e.action), h('td', {}, e.target), h('td', { class: 'muted' }, e.details)))) : empty('No actions recorded.');
}

export const admin = async () => {
  const has = (p) => state.me.permissions.includes(p);
  if (!has('admin.access')) return { node: empty('This area is for staff only.') };
  const TABS = [['matches', 'Matches', matches, 'matches.result'], ['disputes', 'Disputes', disputes, 'disputes.manage'], ['reports', 'Reports', reports, 'reports.manage'], ['users', 'Players', users, 'users.ban'],
    ['servers', 'Servers', servers, 'servers.manage'], ['maps', 'Maps', maps, 'maps.manage'], ['news', 'News', news, 'news.manage'], ['audit', 'Audit', audit, 'audit.view']].filter((t) => has(t[3]));
  const tabs = h('div', { class: 'tabs', role: 'tablist' }); const box = h('div');
  let current = TABS[0];
  const drawTabs = async () => {
    const counts = await get('/api/admin/summary');
    tabs.replaceChildren(...TABS.map((t) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(t === current), onclick: () => { current = t; draw().catch((e) => toast(e.message, true)); } }, counts[t[0]] ? `${t[1]} (${counts[t[0]]})` : t[1])));
  };
  const draw = async (tabsOnly = false) => {
    await drawTabs();
    if (tabsOnly === true) return;
    const tab = current;
    const content = await tab[2](draw);
    if (tab === current) box.replaceChildren(content);
  };
  await draw();
  return { node: h('div', { class: 'stack tight' }, h('h1', {}, 'Admin'), tabs, h('br'), box), update: (type) => { if (type === 'overview') (current[0] === 'matches' ? draw() : drawTabs()).catch(() => {}); } };
};