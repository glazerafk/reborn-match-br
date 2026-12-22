import { randomInt } from 'node:crypto';
import { ApiError, bad, conflict, forbidden, notFound } from './errors.js';
import { balanceTeams } from './rating.js';

export const MATCH_SIZE = 10;
const BLOCKING = "('ready','voting','waiting_server','live')";
const PENALTY_MINUTES = [2, 5, 15, 30];

/** Accepted Elo difference: 200 at first, +50 every 15 s, unlimited after 3 min. */
export const eloWindow = (waitedMs) => (waitedMs >= 180_000 ? Infinity : 200 + 50 * Math.floor(waitedMs / 15_000));

export function selectPlayers(queue, now) {
  const sorted = [...queue].sort((a, b) => a.joined_at - b.joined_at || a.id - b.id);
  for (const anchor of sorted) {
    const window = eloWindow(now - anchor.joined_at);
    const group = [anchor, ...sorted.filter((p) => p !== anchor && Math.abs(p.elo - anchor.elo) <= window)].slice(0, MATCH_SIZE);
    if (group.length === MATCH_SIZE) return group;
  }
  return null;
}

export function createMatchmaking({ db, config, now, hosting, isOnline = () => true, notify = () => {} }) {
  const match = (id) => {
    const row = db.get('SELECT * FROM matches WHERE id = ?', id);
    if (!row) throw notFound('Match not found.');
    return row;
  };
  const players = (id) => db.all('SELECT * FROM match_players WHERE match_id = ?', id);
  const activeMatch = (userId) => db.get(`SELECT m.* FROM matches m JOIN match_players mp ON mp.match_id = m.id
    WHERE mp.user_id = ? AND m.state IN ${BLOCKING} ORDER BY m.id DESC LIMIT 1`, userId) ?? null;
  const cooldown = (userId) => db.get('SELECT MAX(until) AS until FROM penalties WHERE user_id = ? AND until > ?', userId, now())?.until ?? null;
  const requirePlayer = (id, userId) => {
    const row = db.get('SELECT * FROM match_players WHERE match_id = ? AND user_id = ?', id, userId);
    if (!row) throw forbidden('You are not in this match.');
    return row;
  };
  const changedMatch = (id) => notify('match', id, players(id).map((p) => p.user_id));

  function penalize(userId, reason) {
    const recent = db.get('SELECT COUNT(*) AS n FROM penalties WHERE user_id = ? AND created_at > ?', userId, now() - 86_400_000).n;
    const minutes = PENALTY_MINUTES[Math.min(recent, PENALTY_MINUTES.length - 1)];
    db.run('INSERT INTO penalties (user_id, reason, created_at, until) VALUES (?, ?, ?, ?)', userId, reason, now(), now() + minutes * 60_000);
  }

  /** Cancels the ready check; players who did not fail return to the queue with their original wait time. */
  function failReady(id, failedIds, reason) {
    db.tx(() => {
      db.run("UPDATE matches SET state = 'cancelled', deadline = NULL, finished_at = ?, cancel_reason = ? WHERE id = ?", now(), reason, id);
      for (const p of players(id)) {
        if (failedIds.includes(p.user_id)) penalize(p.user_id, reason);
        else db.run('INSERT OR IGNORE INTO queue (user_id, joined_at) VALUES (?, ?)', p.user_id, p.queued_at);
      }
    });
    changedMatch(id);
    notify('queue');
  }

  function startVoting(id) {
    db.tx(() => {
      const list = db.all('SELECT user_id AS id, elo_before AS elo FROM match_players WHERE match_id = ?', id);
      const teams = balanceTeams(list);
      for (const [team, members] of [['A', teams.a], ['B', teams.b]]) {
        members.forEach((p, i) => db.run('UPDATE match_players SET team = ?, captain = ? WHERE match_id = ? AND user_id = ?', team, i === 0 ? 1 : 0, id, p.id));
      }
      db.run("UPDATE matches SET state = 'voting', deadline = ? WHERE id = ?", now() + config.voteSeconds * 1000, id);
    });
    changedMatch(id);
  }

  function finishVoting(id) {
    const votes = db.all(`SELECT m.id, COUNT(v.user_id) AS n FROM maps m LEFT JOIN map_votes v ON v.map_id = m.id AND v.match_id = ?
      WHERE m.active = 1 GROUP BY m.id ORDER BY n DESC`, id);
    const top = votes.filter((v) => v.n === votes[0].n);
    db.run("UPDATE matches SET state = 'waiting_server', map_id = ?, deadline = ? WHERE id = ?",
      top[randomInt(top.length)].id, now() + config.serverWaitSeconds * 1000, id);
    if (!assignServer(id)) changedMatch(id);
  }

  function assignServer(id) {
    const server = db.get(`SELECT * FROM game_servers WHERE enabled = 1 AND friendly_map IS NULL
      AND (managed = 0 OR (? = 1 AND live_password IS NULL))
      AND id NOT IN (SELECT server_id FROM matches WHERE state IN ('waiting_server','live') AND server_id IS NOT NULL) ORDER BY id LIMIT 1`,
    hosting.available() ? 1 : 0);
    if (!server) return false;
    if (server.managed) {
      // Reserved: the match goes live once the game confirms the new password.
      db.run('UPDATE matches SET server_id = ? WHERE id = ?', server.id, id);
      hosting.prepareMatch(id, server, match(id).map_id);
      changedMatch(id);
    } else goLive(id, server.id);
    return true;
  }

  function goLive(id, serverId) {
    db.run("UPDATE matches SET state = 'live', server_id = ?, started_at = ?, deadline = ? WHERE id = ?",
      serverId, now(), now() + config.liveMaxMinutes * 60_000, id);
    changedMatch(id);
  }

  function cancel(id, reason) {
    db.run("UPDATE matches SET state = 'cancelled', deadline = NULL, finished_at = ?, cancel_reason = ? WHERE id = ?", now(), reason, id);
    changedMatch(id);
  }

  function formMatches() {
    for (;;) {
      const queue = db.all('SELECT u.id, u.elo, q.joined_at FROM queue q JOIN users u ON u.id = q.user_id');
      const group = selectPlayers(queue, now());
      if (!group) return;
      const id = db.tx(() => {
        const created = Number(db.run("INSERT INTO matches (state, created_at, deadline) VALUES ('ready', ?, ?)",
          now(), now() + config.readySeconds * 1000).lastInsertRowid);
        for (const p of group) {
          db.run('INSERT INTO match_players (match_id, user_id, queued_at, elo_before) VALUES (?, ?, ?, ?)', created, p.id, p.joined_at, p.elo);
          db.run('DELETE FROM queue WHERE user_id = ?', p.id);
        }
        return created;
      });
      changedMatch(id);
      notify('queue');
    }
  }

  return {
    activeMatch,
    cooldown,
    cancel,

    serverReady(id, serverId) {
      const m = match(id);
      if (m.state === 'waiting_server' && m.server_id === serverId) goLive(id, serverId);
    },

    join(user) {
      if (user.banned_until && user.banned_until > now()) throw new ApiError(403, 'banned', `Account suspended: ${user.ban_reason}`);
      if (activeMatch(user.id)) throw conflict('You are already in a match.', 'in_match');
      const until = cooldown(user.id);
      if (until) throw new ApiError(429, 'cooldown', `Wait ${Math.ceil((until - now()) / 60_000)} min before queueing again.`);
      if (!isOnline(user.id)) throw conflict('The live connection dropped. Wait for it to reconnect and try again.', 'not_connected');
      db.run('INSERT OR IGNORE INTO queue (user_id, joined_at) VALUES (?, ?)', user.id, now());
      notify('queue');
      formMatches();
    },

    leave(userId) {
      if (db.run('DELETE FROM queue WHERE user_id = ?', userId).changes) notify('queue');
    },

    accept(id, userId) {
      if (match(id).state !== 'ready') throw conflict('The ready check has already ended.');
      requirePlayer(id, userId);
      db.run('UPDATE match_players SET accepted = 1 WHERE match_id = ? AND user_id = ?', id, userId);
      if (players(id).every((p) => p.accepted)) startVoting(id);
      else changedMatch(id);
    },

    decline(id, userId) {
      if (match(id).state !== 'ready') throw conflict('The ready check has already ended.');
      if (requirePlayer(id, userId).accepted) throw conflict('You already accepted this match.');
      failReady(id, [userId], 'A player declined the match.');
      formMatches();
    },

    vote(id, userId, mapId) {
      if (match(id).state !== 'voting') throw conflict('Voting is not open.');
      requirePlayer(id, userId);
      if (!db.get('SELECT 1 FROM maps WHERE id = ? AND active = 1', String(mapId ?? ''))) throw bad('Invalid map.');
      db.run('INSERT INTO map_votes (match_id, user_id, map_id) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET map_id = excluded.map_id', id, userId, mapId);
      if (db.get('SELECT COUNT(*) AS n FROM map_votes WHERE match_id = ?', id).n === MATCH_SIZE) finishVoting(id);
      else changedMatch(id);
    },

    tick() {
      const t = now();
      for (const { user_id: userId } of db.all('SELECT user_id FROM queue')) {
        if (!isOnline(userId)) this.leave(userId);
      }
      for (const m of db.all("SELECT * FROM matches WHERE deadline IS NOT NULL AND deadline <= ? AND state IN ('ready','voting','live')", t)) {
        if (m.state === 'ready') failReady(m.id, players(m.id).filter((p) => !p.accepted).map((p) => p.user_id), 'Not everyone accepted in time.');
        else if (m.state === 'voting') finishVoting(m.id);
        else {
          db.run("UPDATE matches SET state = 'awaiting_result', deadline = NULL WHERE id = ?", m.id);
          changedMatch(m.id);
        }
      }
      for (const m of db.all("SELECT * FROM matches WHERE state = 'waiting_server' AND server_id IS NULL ORDER BY id")) {
        if (!assignServer(m.id) && m.deadline <= t) cancel(m.id, 'No game server became available.');
      }
      formMatches();
    },
  };
}