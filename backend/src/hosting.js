import { bad, conflict, notFound } from './errors.js';
import { oneTimePassword } from './rcon.js';

const RETRY_MS = 15_000;
export const MODES = { competitive: 1, wingman: 2 };

/** One-time passwords for the managed server: created for each game and replaced as soon as it ends. */
export function createHosting({ db, now, gameServer, onMatchReady }) {
  let busy = false;
  let retryAt = 0;
  let stopped = false;

  const inUse = (serverId) => db.get("SELECT 1 FROM matches WHERE server_id = ? AND state IN ('waiting_server','live')", serverId);
  const setPassword = (serverId, password) => db.run('UPDATE game_servers SET live_password = ? WHERE id = ?', password, serverId);

  async function open(server, map, mode) {
    busy = true;
    const password = oneTimePassword();
    setPassword(server.id, password);
    try {
      await gameServer.open(password, map, MODES[mode]);
    } finally {
      busy = false;
    }
  }

  async function lock(server) {
    busy = true;
    try {
      await gameServer.close();
      if (!stopped) setPassword(server.id, null);
      return true;
    } catch {
      retryAt = now() + RETRY_MS;
      return false;
    } finally {
      busy = false;
    }
  }

  return {
    /** False while the server is changing passwords or did not answer a moment ago. */
    available: () => !busy && now() >= retryAt,

    prepareMatch(matchId, server, map) {
      open(server, map, 'competitive').then(() => {
        if (!stopped) onMatchReady(matchId, server.id);
      }, () => {
        if (stopped) return;
        retryAt = now() + RETRY_MS;
        setPassword(server.id, null);
        db.run("UPDATE matches SET server_id = NULL WHERE id = ? AND state = 'waiting_server'", matchId);
      });
    },

    async startFriendly(serverId, map, mode) {
      const server = db.get('SELECT * FROM game_servers WHERE id = ?', serverId);
      if (!server) throw notFound('Server not found.');
      if (!server.managed) throw bad('Only the game running on this PC can create games.');
      if (!db.get('SELECT 1 FROM maps WHERE id = ?', String(map ?? ''))) throw bad('Invalid map.');
      if (!Object.hasOwn(MODES, mode)) throw bad('Invalid game mode.');
      if (inUse(serverId)) throw conflict('A match is in progress on this server.');
      if (busy) throw conflict('The server is busy. Try again in a few seconds.');
      db.run('UPDATE game_servers SET friendly_map = ? WHERE id = ?', map, serverId);
      try {
        await open(server, map, mode);
      } catch (error) {
        if (!stopped) db.run('UPDATE game_servers SET friendly_map = NULL, live_password = NULL WHERE id = ?', serverId);
        throw conflict(`${error.message} Open the game with "reborn.cmd game" first.`, 'game_offline');
      }
    },

    async endFriendly(serverId) {
      const server = db.get('SELECT * FROM game_servers WHERE id = ?', serverId);
      if (!server) throw notFound('Server not found.');
      if (!server.friendly_map) throw conflict('There is no friendly game on this server.');
      if (busy) throw conflict('The server is busy. Try again in a few seconds.');
      db.run('UPDATE game_servers SET friendly_map = NULL WHERE id = ?', serverId);
      return lock(server);
    },

    /** Replaces the password of a game that is over. */
    tick() {
      if (busy || now() < retryAt) return;
      const server = db.get('SELECT * FROM game_servers WHERE managed = 1 AND live_password IS NOT NULL AND friendly_map IS NULL');
      if (server && !inUse(server.id)) lock(server);
    },

    stop() { stopped = true; gameServer.stop(); },
  };
}

/** What a player needs to join. */
export function connection(server) {
  const address = `${server.host}:${server.port}`;
  const password = server.managed ? server.live_password : server.password;
  return {
    name: server.name, address,
    link: `csreborn://connect/${address}${password ? `/${password}` : ''}`,
    console: `${password ? `password ${password}; ` : ''}connect ${address}`,
  };
}
