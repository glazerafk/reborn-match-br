import assert from 'node:assert/strict';
import test from 'node:test';
import { simulate } from './simulation.js';

test('10 players go through the full flow', async () => {
  const r = await simulate({ log: () => {} });
  assert.equal(r.match.state, 'finished');
  assert.equal(r.ranking.length, 10);
  assert.ok(r.averageGap <= 20, `unbalanced teams: ${r.averageGap}`);
});