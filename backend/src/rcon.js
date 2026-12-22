import { connect } from 'node:net';
import { randomInt } from 'node:crypto';
import { networkInterfaces } from 'node:os';

const AUTH = 3;
const AUTH_RESPONSE = 2;
const EXEC = 2;
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/** One-time password, safe inside the console and csreborn:// links. */
export const oneTimePassword = () => Array.from({ length: 14 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

function packet(id, type, body) {
  const buffer = Buffer.alloc(14 + Buffer.byteLength(body));
  buffer.writeInt32LE(buffer.length - 4, 0);
  buffer.writeInt32LE(id, 4);
  buffer.writeInt32LE(type, 8);
  buffer.write(body, 12);
  return buffer;
}

/** Runs commands in order through Source RCON and returns the reply to each one. */
export function rcon({ host, port, password, timeoutMs = 4000 }, commands) {
  return new Promise((resolve, reject) => {
    const replies = [];
    let pending = Buffer.alloc(0);
    let step = -1;
    const socket = connect({ host, port });
    const timer = setTimeout(() => finish(new Error('The game server did not answer.')), timeoutMs);
    function finish(error) {
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error); else resolve(replies);
    }
    function next() {
      step++;
      if (step === commands.length) finish();
      else socket.write(packet(step + 1, EXEC, commands[step]));
    }
    socket.on('connect', () => socket.write(packet(1000, AUTH, password)));
    socket.on('error', () => finish(new Error('The game server is not reachable.')));
    socket.on('close', () => finish(new Error('The game server closed the connection.')));
    socket.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 4) {
        const size = pending.readInt32LE(0);
        if (size < 10 || size > 8192) { finish(new Error('Unexpected reply from the game server.')); return; }
        if (pending.length < size + 4) return;
        const id = pending.readInt32LE(4);
        const type = pending.readInt32LE(8);
        const body = pending.toString('utf8', 12, size + 2);
        pending = pending.subarray(size + 4);
        if (step < 0) {
          if (type !== AUTH_RESPONSE) continue;
          if (id !== 1000) { finish(new Error('The game server rejected the RCON password.')); return; }
          next();
        } else if (id === step + 1) { replies.push(body); next(); }
      }
    });
  });
}

/** The game may listen on any address of this computer (a VPN adapter, for example), so all of them are tried. */
function findLocal(port, timeoutMs = 1500) {
  const hosts = ['127.0.0.1', ...Object.values(networkInterfaces()).flat().filter((a) => a.family === 'IPv4' && !a.internal).map((a) => a.address)];
  return Promise.any(hosts.map((host) => new Promise((resolve, reject) => {
    const socket = connect({ host, port });
    const end = (fn, value) => { clearTimeout(timer); socket.destroy(); fn(value); };
    const timer = setTimeout(() => end(reject, new Error('timeout')), timeoutMs);
    socket.on('connect', () => end(resolve, host));
    socket.on('error', (error) => end(reject, error));
  }))).catch(() => { throw new Error('The game is not running on this PC.'); });
}

/** Controls the game server that runs on this computer. */
export function createGameServer({ rconPort, rconPassword, settleMs = [6000, 15_000, 30_000] }) {
  let timers = [];
  const run = async (commands) => {
    if (!rconPassword) throw new Error('The game control is not set up.');
    return rcon({ host: await findLocal(rconPort), port: rconPort, password: rconPassword }, commands);
  };
  const setPassword = async (password) => {
    const [, current] = await run([`sv_password ${password}`, 'sv_password']);
    if (!current.includes(password)) throw new Error('The game server did not accept the new password.');
  };
  const stop = () => { timers.forEach(clearTimeout); timers = []; };
  return {
    /** Locks the server with a new password, then loads the map, which drops whoever was connected. */
    async open(password, map, mode) {
      stop();
      await setPassword(password);
      // The reply may never come because the server is busy loading the map.
      await run(['game_type 0', `game_mode ${mode}`, `map ${map}`]).catch(() => {});
      // The game mode adds bots while the map loads, so they are removed afterwards.
      timers = settleMs.map((ms) => setTimeout(() => { run(['bot_quota 0', 'bot_kick']).catch(() => {}); }, ms));
    },
    async close() {
      stop();
      await setPassword(oneTimePassword());
    },
    stop,
  };
}
