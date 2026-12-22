import assert from 'node:assert/strict';
import test from 'node:test';
import { addServer, connect, createPlayer, queueTen, waitFor, startTestServer } from './helpers.js';

const matchState = (ctx, id) => ctx.app.db.get('SELECT * FROM matches WHERE id = ?', id);
async function reachVoting(ctx) {
  const setup = await queueTen(ctx);
  for (const j of setup.players) await j.api('POST', `/api/matches/${setup.match.id}/accept`);
  return setup;
}
async function reachLive(ctx) {
  const owner = await createPlayer(ctx, 'TestOwner', { role: 'owner' });
  await addServer(ctx, owner);
  const setup = await reachVoting(ctx);
  for (const j of setup.players) await j.api('POST', `/api/matches/${setup.match.id}/vote`, { map: 'de_mirage' });
  return { ...setup, owner };
}

test('decline: penalizes the decliner and returns the others to the queue in the same position', async (t) => {
  const ctx = await startTestServer(); t.after(() => ctx.app.close());
  const { players, match } = await queueTen(ctx);
  const before = ctx.app.db.get('SELECT queued_at FROM match_players WHERE user_id = ?', players[0].id).queued_at;
  await players[0].api('POST', `/api/matches/${match.id}/accept`);
  assert.equal((await players[9].api('POST', `/api/matches/${match.id}/decline`)).status, 200);
  assert.equal(matchState(ctx, match.id).state, 'cancelled');
  assert.equal(ctx.app.db.get('SELECT COUNT(*) AS n FROM queue').n, 9);
  assert.equal(ctx.app.db.get('SELECT joined_at FROM queue WHERE user_id = ?', players[0].id).joined_at, before);
  const retry = await players[9].api('POST', '/api/queue');
  assert.equal(retry.status, 429);
  ctx.advance(2 * 60_000 + 1000);
  assert.equal((await players[9].api('POST', '/api/queue')).status, 200);
});

test('timeout: only those who did not accept are penalized', async (t) => {
  const ctx = await startTestServer(); t.after(() => ctx.app.close());
  const { players, match } = await queueTen(ctx);
  for (const j of players.slice(0, 8)) await j.api('POST', `/api/matches/${match.id}/accept`);
  ctx.advance(31_000);
  await waitFor(() => matchState(ctx, match.id).state === 'cancelled', 'cancellation');
  assert.equal(ctx.app.db.get('SELECT COUNT(*) AS n FROM penalties').n, 2);
  assert.equal(ctx.app.db.get('SELECT COUNT(*) AS n FROM queue').n, 8);
});

test('disconnecting removes from the queue after the grace period', async (t) => {
  const ctx = await startTestServer(); t.after(() => ctx.app.close());
  const j = await connect(ctx, await createPlayer(ctx, 'Vanished'));
  await j.api('POST', '/api/queue');
  j.ws.close();
  await waitFor(() => j.ws.readyState === 3, 'close');
  await new Promise((r) => { setTimeout(r, 150); });
  assert.equal(ctx.app.db.get('SELECT COUNT(*) AS n FROM queue').n, 1);
  ctx.advance(46_000);
  await waitFor(() => ctx.app.db.get('SELECT COUNT(*) AS n FROM queue').n === 0, 'leaving the queue');
});

test('voting ends on time and the match is cancelled when there is no server', async (t) => {
  const ctx = await startTestServer(); t.after(() => ctx.app.close());
  const { players, match } = await reachVoting(ctx);
  assert.equal(matchState(ctx, match.id).state, 'voting');
  await players[0].api('POST', `/api/matches/${match.id}/vote`, { map: 'de_nuke' });
  assert.equal((await players[0].api('POST', `/api/matches/${match.id}/vote`, { map: 'de_austria' })).status, 400);
  ctx.advance(46_000);
  await waitFor(() => matchState(ctx, match.id).state === 'waiting_server', 'end of voting');
  assert.equal(matchState(ctx, match.id).map_id, 'de_nuke');
  ctx.advance(601_000);
  await waitFor(() => matchState(ctx, match.id).state === 'cancelled', 'cancellation without a server');
  assert.equal(ctx.app.db.get('SELECT COUNT(*) AS n FROM penalties').n, 0);
});

test('a regular player cannot change results or Elo', async (t) => {
  const ctx = await startTestServer(); t.after(() => ctx.app.close());
  const { players, match } = await reachLive(ctx);
  const captain = ctx.app.db.get('SELECT user_id FROM match_players WHERE match_id = ? AND captain = 1', match.id).user_id;
  const j = players.find((x) => x.id === captain);
  assert.equal((await j.api('POST', `/api/admin/matches/${match.id}/result`, { scoreA: 16, scoreB: 0 })).status, 403);
  assert.equal((await j.api('POST', `/api/admin/users/${players[1].id}/elo`, { elo: 3000, reason: 'test' })).status, 403);
  await j.api('PATCH', '/api/me', { elo: 3000, role: 'owner' });
  await j.api('POST', `/api/matches/${match.id}/claim`, { scoreA: 16, scoreB: 0 });
  const after = ctx.app.db.get('SELECT elo, role FROM users WHERE id = ?', j.id);
  assert.deepEqual({ ...after }, { elo: 1000, role: 'player' });
  assert.equal(matchState(ctx, match.id).state, 'live');
  const regular = players.find((x) => !ctx.app.db.get('SELECT captain FROM match_players WHERE match_id = ? AND user_id = ?', match.id, x.id).captain);
  assert.equal((await regular.api('POST', `/api/matches/${match.id}/claim`, { scoreA: 16, scoreB: 0 })).status, 403);
});

test('the server link is only shown to match participants', async (t) => {
  const ctx = await startTestServer(); t.after(() => ctx.app.close());
  const { players, match } = await reachLive(ctx);
  assert.equal((await players[0].api('GET', `/api/matches/${match.id}`)).data.server.link, 'csreborn://connect/203.0.113.10:27015/test_password');
  const outsider = await createPlayer(ctx, 'Curious');
  for (const response of [await outsider.api('GET', `/api/matches/${match.id}`), await ctx.request('GET', `/api/matches/${match.id}`), await ctx.request('GET', '/api/overview')]) {
    assert.equal(response.status, 200);
    assert.ok(!JSON.stringify(response.data).includes('203.0.113.10'));
  }
});

test('dispute: correcting recalculates Elo and voiding restores it', async (t) => {
  const ctx = await startTestServer(); t.after(() => ctx.app.close());
  const { players, match, owner } = await reachLive(ctx);
  const elos = () => ctx.app.db.all('SELECT mp.team, u.elo FROM match_players mp JOIN users u ON u.id = mp.user_id WHERE mp.match_id = ?', match.id);
  await owner.api('POST', `/api/admin/matches/${match.id}/result`, { scoreA: 16, scoreB: 8 });
  assert.ok(elos().every((p) => (p.team === 'A' ? p.elo === 1020 : p.elo === 980)));
  await players[0].api('POST', `/api/matches/${match.id}/dispute`, { reason: 'The score was recorded the wrong way around.' });
  let dispute = (await owner.api('GET', '/api/admin/disputes')).data.disputes[0];
  assert.equal((await owner.api('POST', `/api/admin/disputes/${dispute.id}`, { action: 'correct', scoreA: 8, scoreB: 16, resolution: 'Score was swapped.' })).status, 200);
  assert.ok(elos().every((p) => (p.team === 'A' ? p.elo === 980 : p.elo === 1020)));
  await players[1].api('POST', `/api/matches/${match.id}/dispute`, { reason: 'The server crashed mid-match.' });
  dispute = (await owner.api('GET', '/api/admin/disputes')).data.disputes[0];
  await owner.api('POST', `/api/admin/disputes/${dispute.id}`, { action: 'void', resolution: 'Match voided.' });
  assert.ok(elos().every((p) => p.elo === 1000));
  assert.equal(matchState(ctx, match.id).state, 'cancelled');
});

test('a moderator cannot judge a match they played', async (t) => {
  const ctx = await startTestServer(); t.after(() => ctx.app.close());
  const { players, match } = await reachLive(ctx);
  ctx.app.db.run("UPDATE users SET role = 'moderator' WHERE id = ?", players[0].id);
  assert.equal((await players[0].api('POST', `/api/admin/matches/${match.id}/result`, { scoreA: 16, scoreB: 2 })).status, 403);
  assert.equal((await players[0].api('POST', '/api/admin/servers', {})).status, 403);
});