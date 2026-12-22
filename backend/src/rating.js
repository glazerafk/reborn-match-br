export const START_ELO = 1000;
export const MIN_ELO = 100;
export const CALIBRATION_MATCHES = 5;

export const RANKS = [
  { id: 'capybara', name: 'Capybara', min: 0 },
  { id: 'coati', name: 'Coati', min: 850 },
  { id: 'maned-wolf', name: 'Maned Wolf', min: 1000 },
  { id: 'caracara', name: 'Caracara', min: 1150 },
  { id: 'caiman', name: 'Caiman', min: 1300 },
  { id: 'anaconda', name: 'Anaconda', min: 1450 },
  { id: 'harpy-eagle', name: 'Harpy Eagle', min: 1650 },
  { id: 'jaguar', name: 'Jaguar', min: 1900 },
];

export function rankFor(elo) {
  const index = RANKS.findLastIndex((r) => elo >= r.min);
  const rank = RANKS[Math.max(0, index)];
  return { ...rank, level: Math.max(0, index) + 1, next: RANKS[index + 1]?.min ?? null };
}

const average = (values) => values.reduce((a, b) => a + b, 0) / values.length;
export const expectedScore = (own, other) => 1 / (1 + 10 ** ((other - own) / 400));
export const kFactor = (played) => (played < 10 ? 40 : 24);

/** players: [{ user_id, team, elo_before, played }] -> Map user_id => change */
export function computeDeltas(players, scoreA, scoreB) {
  const avg = (team) => average(players.filter((p) => p.team === team).map((p) => p.elo_before));
  const expectedA = expectedScore(avg('A'), avg('B'));
  const actualA = scoreA === scoreB ? 0.5 : scoreA > scoreB ? 1 : 0;
  return new Map(players.map((p) => {
    const diff = p.team === 'A' ? actualA - expectedA : expectedA - actualA;
    return [p.user_id, Math.round(kFactor(p.played) * diff)];
  }));
}

/** MR15 score: 16 wins, 15-15 is a draw, MR3 overtime. */
export function isValidScore(a, b) {
  if (![a, b].every((n) => Number.isInteger(n) && n >= 0 && n <= 99)) return false;
  const win = Math.max(a, b);
  const lose = Math.min(a, b);
  if (win === 16) return lose <= 14;
  if (win === lose) return win === 15;
  if (win < 19 || (win - 16) % 3 !== 0) return false;
  return lose >= win - 4 && lose <= win - 2;
}

/** Tries all 126 possible splits of 10 players and keeps the most balanced one. */
export function balanceTeams(players) {
  const size = players.length / 2;
  if (!Number.isInteger(size) || size < 1) throw new Error('Odd number of players.');
  const sorted = [...players].sort((a, b) => b.elo - a.elo || a.id - b.id);
  const total = sorted.reduce((sum, p) => sum + p.elo, 0);
  let best = null;
  const pick = (start, chosen, sum) => {
    if (chosen.length === size) {
      const rest = sorted.filter((_, i) => !chosen.includes(i));
      const gap = Math.abs(sum * 2 - total);
      // Tie-break: the strongest player on each side as close as possible.
      const topGap = Math.abs(sorted[chosen[0]].elo - rest[0].elo);
      if (!best || gap < best.gap || (gap === best.gap && topGap < best.topGap)) {
        best = { gap, topGap, a: chosen.map((i) => sorted[i]), b: rest };
      }
      return;
    }
    for (let i = start; i < sorted.length; i++) pick(i + 1, [...chosen, i], sum + sorted[i].elo);
  };
  pick(1, [0], sorted[0].elo);
  return { a: best.a, b: best.b, averageGap: best.gap / size };
}