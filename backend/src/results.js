import { bad, conflict, forbidden, notFound } from './errors.js';
import { computeDeltas, isValidScore, MIN_ELO } from './rating.js';

const DISPUTE_WINDOW_MS = 48 * 3_600_000;

export function createResults({ db, now, notify = () => {} }) {
  const getMatch = (id) => {
    const row = db.get('SELECT * FROM matches WHERE id = ?', id);
    if (!row) throw notFound('Match not found.');
    return row;
  };
  const ids = (id) => db.all('SELECT user_id FROM match_players WHERE match_id = ?', id).map((p) => p.user_id);
  const changed = (id) => { notify('match', id, ids(id)); notify('ranking'); };

  function changeElo(userId, delta, reason, matchId = null) {
    const before = db.get('SELECT elo FROM users WHERE id = ?', userId).elo;
    const after = Math.max(MIN_ELO, before + delta);
    db.run('UPDATE users SET elo = ? WHERE id = ?', after, userId);
    if (after !== before) {
      db.run('INSERT INTO elo_events (user_id, match_id, delta, elo_after, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        userId, matchId, after - before, after, reason, now());
    }
    return after - before;
  }

  function revert(id) {
    for (const p of db.all('SELECT user_id, elo_delta FROM match_players WHERE match_id = ? AND elo_delta <> 0', id)) {
      changeElo(p.user_id, -p.elo_delta, 'Previous result reverted', id);
    }
    db.run('UPDATE match_players SET elo_delta = 0 WHERE match_id = ?', id);
  }

  function apply(id, { scoreA, scoreB, forfeit = false, stats = [], source }) {
    const ok = forfeit
      ? [scoreA, scoreB].every((n) => Number.isInteger(n) && n >= 0 && n <= 16) && scoreA !== scoreB
      : isValidScore(scoreA, scoreB);
    if (!ok) throw bad('Invalid MR15 score (e.g. 16-9, 15-15, 19-17). For a surrender, tick the forfeit option.');
    const list = db.all(`SELECT mp.user_id, mp.team, mp.elo_before,
      (SELECT COUNT(*) FROM match_players x JOIN matches m ON m.id = x.match_id
        WHERE x.user_id = mp.user_id AND m.state = 'finished' AND m.id <> mp.match_id) AS played
      FROM match_players mp WHERE mp.match_id = ?`, id);
    const members = new Set(list.map((p) => p.user_id));
    for (const s of stats) {
      if (!members.has(s.user_id)) throw bad('The stats include someone who did not play this match.');
      const values = [s.kills, s.deaths, s.assists, s.mvps];
      if (!values.every((n) => Number.isInteger(n) && n >= 0 && n <= 200)) throw bad('Invalid stats.');
      db.run('UPDATE match_players SET kills = ?, deaths = ?, assists = ?, mvps = ? WHERE match_id = ? AND user_id = ?', ...values, id, s.user_id);
    }
    for (const [userId, delta] of computeDeltas(list, scoreA, scoreB)) {
      const applied = changeElo(userId, delta, 'Ranked match', id);
      db.run('UPDATE match_players SET elo_delta = ? WHERE match_id = ? AND user_id = ?', applied, id, userId);
    }
    db.run(`UPDATE matches SET state = 'finished', deadline = NULL, score_a = ?, score_b = ?, forfeit = ?, result_source = ?,
      finished_at = COALESCE(finished_at, ?) WHERE id = ?`, scoreA, scoreB, forfeit ? 1 : 0, source, now(), id);
  }

  return {
    changeElo,

    /** Moderators and admins cannot record results for matches they played. */
    assertImpartial(id, actor) {
      if (actor.role !== 'owner' && ids(id).includes(actor.id)) throw forbidden('You played this match. Ask another staff member.');
    },

    record(id, data) {
      const m = getMatch(id);
      if (!['live', 'awaiting_result'].includes(m.state)) throw conflict('This match is not waiting for a result.');
      db.tx(() => apply(id, data));
      changed(id);
    },

    claim(id, userId, scoreA, scoreB) {
      const m = getMatch(id);
      if (!['live', 'awaiting_result'].includes(m.state)) throw conflict('This match is not accepting score reports.');
      const p = db.get('SELECT * FROM match_players WHERE match_id = ? AND user_id = ?', id, userId);
      if (!p?.captain) throw forbidden('Only captains can report the score.');
      if (!isValidScore(scoreA, scoreB)) throw bad('Invalid MR15 score (e.g. 16-9, 15-15, 19-17).');
      db.tx(() => {
        db.run(`INSERT INTO score_claims (match_id, team, user_id, score_a, score_b, created_at) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT DO UPDATE SET score_a = excluded.score_a, score_b = excluded.score_b, created_at = excluded.created_at`,
        id, p.team, userId, scoreA, scoreB, now());
        // With both reports in, the game is over: free the players and the server. The result still depends on staff.
        if (db.get('SELECT COUNT(*) AS n FROM score_claims WHERE match_id = ?', id).n === 2) {
          db.run("UPDATE matches SET state = 'awaiting_result', deadline = NULL WHERE id = ?", id);
        }
      });
      notify('match', id, ids(id));
    },

    openDispute(id, userId, reason) {
      const m = getMatch(id);
      if (!ids(id).includes(userId)) throw forbidden('You are not in this match.');
      if (m.state !== 'finished') throw conflict('Only finished matches can be disputed.');
      if (now() - m.finished_at > DISPUTE_WINDOW_MS) throw conflict('The 48-hour dispute window has closed.');
      if (db.get("SELECT 1 FROM disputes WHERE match_id = ? AND status = 'open'", id)) throw conflict('There is already an open dispute for this match.');
      db.run('INSERT INTO disputes (match_id, opened_by, reason, created_at) VALUES (?, ?, ?, ?)', id, userId, reason, now());
      notify('match', id, ids(id));
    },

    resolveDispute(disputeId, actor, { action, resolution, scoreA, scoreB, forfeit }) {
      const d = db.get('SELECT * FROM disputes WHERE id = ?', disputeId);
      if (!d) throw notFound('Dispute not found.');
      if (d.status !== 'open') throw conflict('This dispute has already been resolved.');
      this.assertImpartial(d.match_id, actor);
      const status = { keep: 'kept', correct: 'corrected', void: 'voided' }[action];
      if (!status) throw bad('Invalid decision.');
      db.tx(() => {
        if (action !== 'keep') revert(d.match_id);
        if (action === 'correct') apply(d.match_id, { scoreA, scoreB, forfeit, source: 'staff' });
        if (action === 'void') db.run("UPDATE matches SET state = 'cancelled', cancel_reason = 'Voided after a dispute.' WHERE id = ?", d.match_id);
        db.run('UPDATE disputes SET status = ?, resolution = ?, handled_by = ?, handled_at = ? WHERE id = ?', status, resolution, actor.id, now(), disputeId);
      });
      changed(d.match_id);
      return d.match_id;
    },
  };
}