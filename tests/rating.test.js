import assert from 'node:assert/strict';
import test from 'node:test';
import { isPrivateHost } from '../backend/src/routes.js';
import { eloWindow, selectPlayers } from '../backend/src/matchmaking.js';
import { balanceTeams, computeDeltas, isValidScore, rankFor } from '../backend/src/rating.js';

const players = (elos) => elos.map((elo, i) => ({ id: i + 1, elo, joined_at: i }));

test('balancing finds the ideal split', () => {
  const { a, b, averageGap } = balanceTeams(players([2000, 1800, 1600, 1400, 1200, 1200, 1400, 1600, 1800, 2000]));
  assert.equal(a.length, 5);
  assert.equal(b.length, 5);
  assert.equal(new Set([...a, ...b].map((p) => p.id)).size, 10);
  assert.equal(averageGap, 0);
});

test('balancing is as good as an exhaustive search', () => {
  for (let round = 0; round < 30; round++) {
    const list = players(Array.from({ length: 10 }, (_, i) => 700 + ((round * 7919 + i * i * 104729) % 1500)));
    const total = list.reduce((s, p) => s + p.elo, 0);
    let best = Infinity;
    for (let mask = 0; mask < 1024; mask++) {
      const team = list.filter((_, i) => mask & (1 << i));
      if (team.length === 5) best = Math.min(best, Math.abs(2 * team.reduce((s, p) => s + p.elo, 0) - total) / 5);
    }
    assert.equal(balanceTeams(list).averageGap, best);
  }
});

test('Elo: an upset is worth more and the sum is zero with equal K', () => {
  const makeTeam = (team, elo, base) => Array.from({ length: 5 }, (_, i) => ({ user_id: base + i, team, elo_before: elo, played: 50 }));
  const list = [...makeTeam('A', 1000, 1), ...makeTeam('B', 1200, 11)];
  const underdog = computeDeltas(list, 16, 10);
  const favorite = computeDeltas(list, 10, 16);
  assert.ok(underdog.get(1) > favorite.get(11));
  assert.equal([...underdog.values()].reduce((a, b) => a + b, 0), 0);
  assert.ok(computeDeltas(list, 15, 15).get(1) > 0);
});

test('MR15 scores', () => {
  for (const [a, b] of [[16, 0], [14, 16], [15, 15], [19, 15], [19, 17], [22, 20]]) assert.ok(isValidScore(a, b), `${a}-${b}`);
  for (const [a, b] of [[16, 15], [17, 3], [15, 10], [19, 14], [19, 18], [22, 17], [-1, 16], [16.5, 3]]) assert.ok(!isValidScore(a, b), `${a}-${b}`);
});

test('ranks', () => {
  assert.equal(rankFor(100).id, 'capybara');
  assert.equal(rankFor(1000).id, 'maned-wolf');
  assert.equal(rankFor(9999).id, 'jaguar');
});

test('the Elo window widens with waiting', () => {
  assert.equal(eloWindow(0), 200);
  assert.equal(eloWindow(180_000), Infinity);
  const list = players([1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1900]);
  assert.equal(selectPlayers(list, 1000), null);
  assert.equal(selectPlayers(list, 200_000).length, 10);
});

test('local network addresses are recognized', () => {
  for (const h of ['localhost', '192.168.0.2', '10.1.1.1', '172.20.0.1', '100.100.1.1', 'pc.lan', 'MYPC']) assert.ok(isPrivateHost(h), h);
  for (const h of ['203.0.113.10', '172.32.0.1', 'game.example.com', '10.example.com']) assert.ok(!isPrivateHost(h), h);
});