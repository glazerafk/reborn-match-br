import { can, PERMISSIONS } from './auth.js';
import { notFound } from './errors.js';
import { connection } from './hosting.js';
import { CALIBRATION_MATCHES, rankFor } from './rating.js';

export const PAGE_SIZE = 20;
const FINISHED = "m.state = 'finished'";
const WON = "((mp.team = 'A' AND m.score_a > m.score_b) OR (mp.team = 'B' AND m.score_b > m.score_a))";
const LOST = "((mp.team = 'A' AND m.score_a < m.score_b) OR (mp.team = 'B' AND m.score_b < m.score_a))";

const card = (u) => ({ nickname: u.nickname, avatar: u.avatar, elo: u.elo, rank: rankFor(u.elo) });
export const page = (value) => Math.min(10_000, Math.max(1, Number.parseInt(value ?? '1', 10) || 1));

export function createViews({ db, now, matchmaking, onlineCount }) {
  const stats = (userId) => {
    const s = db.get(`SELECT COUNT(*) AS matches, COALESCE(SUM(${WON}), 0) AS wins, COALESCE(SUM(${LOST}), 0) AS losses,
      SUM(mp.kills) AS kills, SUM(mp.deaths) AS deaths, SUM(mp.assists) AS assists, SUM(mp.mvps) AS mvps
      FROM match_players mp JOIN matches m ON m.id = mp.match_id WHERE mp.user_id = ? AND ${FINISHED}`, userId);
    return {
      ...s,
      draws: s.matches - s.wins - s.losses,
      winRate: s.matches ? Math.round((s.wins / s.matches) * 100) : null,
      kd: s.deaths ? Number((s.kills / s.deaths).toFixed(2)) : null,
      calibrating: s.matches < CALIBRATION_MATCHES,
    };
  };

  const summary = (m) => {
    const avg = db.get(`SELECT AVG(CASE WHEN team = 'A' THEN elo_before END) AS a, AVG(CASE WHEN team = 'B' THEN elo_before END) AS b
      FROM match_players WHERE match_id = ?`, m.id);
    const map = m.map_id ? db.get('SELECT id, name FROM maps WHERE id = ?', m.map_id) : null;
    return {
      id: m.id, state: m.state, map, createdAt: m.created_at, startedAt: m.started_at, finishedAt: m.finished_at,
      scoreA: m.score_a, scoreB: m.score_b, forfeit: Boolean(m.forfeit), cancelReason: m.cancel_reason,
      avgEloA: avg.a && Math.round(avg.a), avgEloB: avg.b && Math.round(avg.b),
    };
  };

  return {
    stats,

    me(user) {
      const active = matchmaking.activeMatch(user.id);
      return {
        ...card(user),
        role: user.role,
        permissions: PERMISSIONS[user.role],
        publicHistory: Boolean(user.public_history),
        bannedUntil: user.banned_until > now() ? user.banned_until : null,
        banReason: user.banned_until > now() ? user.ban_reason : null,
        queuedAt: db.get('SELECT joined_at FROM queue WHERE user_id = ?', user.id)?.joined_at ?? null,
        cooldownUntil: matchmaking.cooldown(user.id),
        activeMatch: active && { id: active.id, state: active.state, deadline: active.deadline },
        serverNow: now(),
      };
    },

    overview() {
      const queue = db.all('SELECT u.nickname, u.avatar, u.elo FROM queue q JOIN users u ON u.id = q.user_id ORDER BY q.joined_at LIMIT 50');
      const live = db.all("SELECT * FROM matches m WHERE m.state IN ('voting','waiting_server','live') ORDER BY m.id DESC LIMIT 12");
      return {
        queue: { count: db.get('SELECT COUNT(*) AS n FROM queue').n, players: queue.map(card) },
        live: live.map(summary),
        liveCount: db.get("SELECT COUNT(*) AS n FROM matches WHERE state IN ('voting','waiting_server','live')").n,
        ranking: this.ranking({ page: 1 }).players.slice(0, 5),
        news: db.all('SELECT n.id, n.title, n.body, n.created_at AS createdAt, u.nickname AS author FROM news n LEFT JOIN users u ON u.id = n.author_id ORDER BY n.id DESC LIMIT 5'),
        online: onlineCount(),
        players: db.get('SELECT COUNT(*) AS n FROM users WHERE deleted_at IS NULL').n,
        serversAvailable: db.get('SELECT COUNT(*) AS n FROM game_servers WHERE enabled = 1').n,
        serverNow: now(),
      };
    },

    ranking({ page: p, q = '' }) {
      const like = `%${String(q).slice(0, 16).replace(/[\\%_]/g, '\\$&')}%`;
      const ranked = `SELECT u.id, u.nickname, u.avatar, u.elo, COUNT(*) AS matches, SUM(${WON}) AS wins,
          ROW_NUMBER() OVER (ORDER BY u.elo DESC, SUM(${WON}) DESC, u.id) AS position
        FROM users u JOIN match_players mp ON mp.user_id = u.id JOIN matches m ON m.id = mp.match_id
        WHERE ${FINISHED} AND u.deleted_at IS NULL GROUP BY u.id`;
      const total = db.get(`SELECT COUNT(*) AS n FROM (${ranked}) WHERE nickname LIKE ? ESCAPE '\\'`, like).n;
      const rows = db.all(`SELECT * FROM (${ranked}) WHERE nickname LIKE ? ESCAPE '\\' ORDER BY position LIMIT ? OFFSET ?`,
        like, PAGE_SIZE, (page(p) - 1) * PAGE_SIZE);
      return {
        total, page: page(p), pageSize: PAGE_SIZE,
        players: rows.map((u) => ({
          ...card(u), position: u.position, matches: u.matches, wins: u.wins,
          winRate: Math.round((u.wins / u.matches) * 100), calibrating: u.matches < CALIBRATION_MATCHES,
        })),
      };
    },

    player(nickname, viewer) {
      const u = db.get('SELECT * FROM users WHERE nickname = ? AND deleted_at IS NULL', nickname);
      if (!u) throw notFound('Player not found.');
      const position = db.get(`SELECT COUNT(DISTINCT u.id) + 1 AS n FROM users u JOIN match_players mp ON mp.user_id = u.id
        JOIN matches m ON m.id = mp.match_id WHERE ${FINISHED} AND u.deleted_at IS NULL AND u.elo > ?`, u.elo).n;
      const s = stats(u.id);
      const visible = Boolean(u.public_history) || viewer?.id === u.id || can(viewer, 'admin.access');
      return {
        ...card(u), role: u.role, createdAt: u.created_at, stats: s, position: s.matches ? position : null, historyVisible: visible,
      };
    },

    playerMatches(nickname, viewer, p) {
      const profile = this.player(nickname, viewer);
      if (!profile.historyVisible) return { total: 0, page: 1, pageSize: PAGE_SIZE, matches: [], hidden: true };
      const { id } = db.get('SELECT id FROM users WHERE nickname = ? AND deleted_at IS NULL', nickname);
      const from = `FROM matches m JOIN match_players mp ON mp.match_id = m.id WHERE mp.user_id = ? AND m.state IN ('finished','awaiting_result')`;
      return {
        total: db.get(`SELECT COUNT(*) AS n ${from}`, id).n, page: page(p), pageSize: PAGE_SIZE,
        matches: db.all(`SELECT m.*, mp.team, mp.elo_delta, mp.kills, mp.deaths, mp.assists ${from} ORDER BY m.id DESC LIMIT ? OFFSET ?`,
          id, PAGE_SIZE, (page(p) - 1) * PAGE_SIZE).map((m) => ({
          ...summary(m), team: m.team, eloDelta: m.elo_delta, kills: m.kills, deaths: m.deaths, assists: m.assists,
        })),
      };
    },

    matches({ filter, page: p }) {
      const states = filter === 'finished' ? "('finished')" : "('voting','waiting_server','live','awaiting_result')";
      return {
        total: db.get(`SELECT COUNT(*) AS n FROM matches WHERE state IN ${states}`).n, page: page(p), pageSize: PAGE_SIZE,
        matches: db.all(`SELECT * FROM matches WHERE state IN ${states} ORDER BY id DESC LIMIT ? OFFSET ?`, PAGE_SIZE, (page(p) - 1) * PAGE_SIZE).map(summary),
      };
    },

    match(id, viewer) {
      const m = db.get('SELECT * FROM matches WHERE id = ?', id);
      if (!m) throw notFound('Match not found.');
      const rows = db.all('SELECT mp.*, u.nickname, u.avatar, u.elo FROM match_players mp JOIN users u ON u.id = mp.user_id WHERE mp.match_id = ? ORDER BY mp.team, mp.captain DESC, mp.elo_before DESC', id);
      const mine = viewer && rows.find((p) => p.user_id === viewer.id);
      const staff = can(viewer, 'admin.access');
      const view = {
        ...summary(m), deadline: m.deadline, resultSource: m.result_source, serverNow: now(),
        accepted: rows.filter((p) => p.accepted).length, total: rows.length,
        // Before the ready check ends nobody sees who is in the match, to prevent selective declining.
        players: m.state === 'ready' || !rows[0]?.team ? [] : rows.map((p) => ({
          ...card(p), elo: p.elo_before, rank: rankFor(p.elo_before), team: p.team, captain: Boolean(p.captain),
          eloDelta: m.state === 'finished' ? p.elo_delta : null,
          kills: p.kills, deaths: p.deaths, assists: p.assists, mvps: p.mvps,
        })),
        me: mine ? { team: mine.team, captain: Boolean(mine.captain), accepted: Boolean(mine.accepted) } : null,
      };
      if (m.state === 'voting') {
        view.votes = db.all(`SELECT m.id, m.name, COUNT(v.user_id) AS votes FROM maps m LEFT JOIN map_votes v ON v.map_id = m.id AND v.match_id = ?
          WHERE m.active = 1 GROUP BY m.id ORDER BY m.name`, id);
        view.myVote = mine ? db.get('SELECT map_id FROM map_votes WHERE match_id = ? AND user_id = ?', id, viewer.id)?.map_id ?? null : null;
      }
      if ((mine || staff) && m.state === 'live' && m.server_id) {
        view.server = connection(db.get('SELECT * FROM game_servers WHERE id = ?', m.server_id));
      }
      if (mine || staff) {
        view.claims = db.all('SELECT c.team, c.score_a AS scoreA, c.score_b AS scoreB, u.nickname FROM score_claims c JOIN users u ON u.id = c.user_id WHERE c.match_id = ? ORDER BY c.team', id);
        view.disputes = db.all('SELECT id, status, reason, resolution, created_at AS createdAt FROM disputes WHERE match_id = ? ORDER BY id DESC', id);
      }
      return view;
    },
  };
}