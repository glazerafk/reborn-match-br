import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '../..');

const int = (value, fallback) => {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};
const list = (value) => (value ?? '').split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);

export function loadConfig(env = process.env) {
  return {
    host: env.HOST || '127.0.0.1',
    port: int(env.PORT, 8787),
    databasePath: path.resolve(ROOT, env.DATABASE_PATH || 'database/data/reborn-match.db'),
    frontendOrigins: list(env.FRONTEND_ORIGINS),
    publicUrl: (env.PUBLIC_API_URL || '').replace(/\/$/, ''),
    trustCloudflare: env.TRUST_CLOUDFLARE === 'true',
    allowPrivateServers: env.ALLOW_PRIVATE_SERVERS === 'true',
    readySeconds: int(env.READY_SECONDS, 30),
    voteSeconds: int(env.VOTE_SECONDS, 45),
    serverWaitSeconds: int(env.SERVER_WAIT_SECONDS, 600),
    liveMaxMinutes: int(env.LIVE_MAX_MINUTES, 180),
    offlineGraceSeconds: int(env.OFFLINE_GRACE_SECONDS, 45),
    rconPort: int(env.GAME_RCON_PORT, 27015),
    rconPassword: env.GAME_RCON_PASSWORD || '',
    rateLimits: env.RATE_LIMITS !== 'false',
    tickMs: 1000,
  };
}