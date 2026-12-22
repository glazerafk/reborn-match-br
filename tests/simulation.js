/**
 * SIMULATION with 10 fictional players.
 *   reborn.cmd test  runs a full match and exits
 *   reborn.cmd demo  keeps the backend up with 9 bots in the queue: you join as the 10th
 *
 * Real: HTTP, WebSocket, database, queue, balancing, voting, Elo, permissions and disputes.
 * Simulated: the players, the game server (documentation IP) and the score.
 */
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { addServer, createPlayer, queueTen, waitFor, PASSWORD, startTestServer } from './helpers.js';

const ELOS = [1420, 1310, 1250, 1180, 1120, 1090, 1010, 980, 900, 840];

async function playMatch(ctx, owner, players, match, score, log) {
  const route = `/api/matches/${match.id}`;
  await Promise.all(players.map((j) => j.api('POST', `${route}/accept`)));
  const voting = (await players[0].api('GET', route)).data;
  assert.equal(voting.state, 'voting');
  log(`3. All 10 accepted. Average Elo: ${voting.avgEloA} x ${voting.avgEloB}`);

  const maps = ['de_mirage', 'de_inferno', 'de_mirage', 'de_nuke'];
  await Promise.all(players.map((j, i) => j.api('POST', `${route}/vote`, { map: maps[i % maps.length] })));
  const liveMatch = (await players[0].api('GET', route)).data;
  assert.equal(liveMatch.state, 'live');
  assert.equal(liveMatch.map.id, 'de_mirage');
  log(`4. Most voted map: ${liveMatch.map.name}. Link delivered: ${liveMatch.server.link.replace(/[^/]+$/, '***')}`);

  const captains = liveMatch.players.filter((p) => p.captain).map((p) => players.find((j) => j.nickname === p.nickname));
  for (const c of captains) assert.equal((await c.api('POST', `${route}/claim`, score)).status, 200);
  const denied = await captains[0].api('POST', `/api/admin/matches/${match.id}/result`, score);
  assert.equal(denied.status, 403);
  log('5. Captains reported the score. A player trying to record the result: blocked (403)');

  const stats = liveMatch.players.map((p, i) => ({ nickname: p.nickname, kills: 24 - i, deaths: 14 + (i % 5), assists: i % 6, mvps: i % 4 }));
  const end = await owner.api('POST', `/api/admin/matches/${match.id}/result`, { ...score, stats });
  assert.equal(end.status, 200);
  return { liveMatch, final: end.data };
}

export async function simulate({ log = console.log, keep = false, ctx = null } = {}) {
  ctx ??= await startTestServer();
  try {
    const owner = await createPlayer(ctx, 'Organizer', { role: 'owner' });
    assert.equal((await addServer(ctx, owner)).status, 200);
    log('1. Backend started, staff account and fictional server created');

    const { players } = await queueTen(ctx, ELOS);
    // The Elo gaps require waiting; move the clock forward so the window widens.
    ctx.advance(181_000);
    const match = await waitFor(() => ctx.app.db.get("SELECT * FROM matches WHERE state = 'ready'"), 'match creation');
    log('2. 10 players registered, connected and queued. Match found');

    const { liveMatch, final } = await playMatch(ctx, owner, players, match, { scoreA: 16, scoreB: 12 }, log);
    const deltas = final.players.map((p) => p.eloDelta);
    assert.ok(final.players.every((p) => (p.team === 'A' ? p.eloDelta > 0 : p.eloDelta < 0)));
    log(`6. Result 16-12 recorded by staff. Elo: from ${Math.min(...deltas)} to +${Math.max(...deltas)}`);

    const loser = players.find((j) => j.nickname === final.players.find((p) => p.team === 'B').nickname);
    const winner = final.players.find((p) => p.team === 'A').nickname;
    assert.equal((await loser.api('POST', '/api/reports', { nickname: winner, match: match.id, reason: 'Toxic behavior', details: 'Fictional report from the simulation.' })).status, 200);
    assert.equal((await loser.api('POST', `/api/matches/${match.id}/dispute`, { reason: 'Fictional dispute from the simulation.' })).status, 200);
    const { disputes } = (await owner.api('GET', '/api/admin/disputes')).data;
    if (!keep) assert.equal((await owner.api('POST', `/api/admin/disputes/${disputes[0].id}`, { action: 'keep', resolution: 'Score checked.' })).status, 200);
    log('7. Report and dispute opened' + (keep ? '' : '; dispute resolved keeping the score'));

    const ranking = (await ctx.request('GET', '/api/ranking')).data.players;
    const history = (await ctx.request('GET', `/api/players/${winner}/matches`)).data;
    assert.equal(ranking.length, 10);
    assert.equal(history.total, 1);
    assert.ok(players.every((j) => j.notices > 0), 'everyone received real-time updates');
    log(`8. Ranking and history updated. Leader: ${ranking[0].nickname} (${ranking[0].elo})`);
    return { ctx, owner, players, match: final, ranking, averageGap: Math.abs(liveMatch.avgEloA - liveMatch.avgEloB) };
  } finally {
    if (!keep) await ctx.app.close();
  }
}

/** Demo bots: they accept and vote on their own; the fictional staff records the score. */
function startBots(ctx, owner, bots) {
  setInterval(async () => {
    for (const bot of bots) {
      const match = bot.me?.activeMatch;
      if (match?.state === 'ready') await bot.api('POST', `/api/matches/${match.id}/accept`);
      else if (match?.state === 'voting') await bot.api('POST', `/api/matches/${match.id}/vote`, { map: ['de_mirage', 'de_dust2', 'de_nuke'][bot.id % 3] });
      else if (!match && !bot.me?.queuedAt && !bot.me?.cooldownUntil) await bot.api('POST', '/api/queue');
    }
    for (const m of ctx.app.db.all("SELECT id, started_at FROM matches WHERE state = 'live'")) {
      if (Date.now() + ctx.clock.extra - m.started_at > 60_000) await owner.api('POST', `/api/admin/matches/${m.id}/result`, { scoreA: 13, scoreB: 16 });
    }
  }, 1500);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--serve')) {
    const ctx = await startTestServer({ port: Number(process.env.PORT) || 8790, tickMs: 1000 });
    const { owner, players } = await simulate({ keep: true, ctx });
    await owner.api('POST', '/api/admin/news', { title: 'Demo environment', body: 'All players, matches and results on this page are fictional. The data disappears when the demo stops.' });
    startBots(ctx, owner, players.slice(0, 9));
    console.log(`\nDEMO running at: ${ctx.base}\nCreate an account and join the queue as the 10th player, or use the fictional owner account: Organizer / ${PASSWORD}\nEverything is in memory and disappears on exit (Ctrl+C).`);
  } else {
    console.log('SIMULATION: fictional players, game server and score\n');
    await simulate();
    console.log('\nFull flow completed.');
    process.exit(0);
  }
}
