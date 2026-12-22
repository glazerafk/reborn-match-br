import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { ApiError, bad, forbidden } from './errors.js';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
};
const MAX_BODY = 32 * 1024;

export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

export function createRouter() {
  const routes = [];
  const add = (method) => (pattern, handler) => {
    const keys = [];
    const regex = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, key) => { keys.push(key); return '([^/]+)'; })}$`);
    routes.push({ method, regex, keys, handler });
  };
  return {
    get: add('GET'), post: add('POST'), patch: add('PATCH'), delete: add('DELETE'), put: add('PUT'),
    find(method, pathname) {
      for (const route of routes) {
        const found = route.method === method && route.regex.exec(pathname);
        if (!found) continue;
        try {
          return { handler: route.handler, params: Object.fromEntries(route.keys.map((k, i) => [k, decodeURIComponent(found[i + 1])])) };
        } catch { throw bad('Invalid address.'); }
      }
      return null;
    },
  };
}

export async function readRaw(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new ApiError(413, 'body_too_large', 'Request too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
export function parseJson(raw) {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* falls through to the error below */ }
  throw bad('Invalid JSON.');
}

export function sendJson(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

export const cookieValue = (req, name) => (req.headers.cookie ?? '').split(';').map((c) => c.trim().split('=')).find(([k]) => k === name)?.[1] ?? null;

export function isSameOrigin(req) {
  const { origin, host } = req.headers;
  if (!origin) return false;
  try { return new URL(origin).host === host; } catch { return false; }
}
/** Blocks CSRF: cookie-authenticated writes are only valid from the same origin. */
export function assertCookieWrite(req) {
  if (!['GET', 'HEAD'].includes(req.method) && !isSameOrigin(req)) throw forbidden('Origin not allowed.');
}

export function createRateLimiter({ enabled, now }) {
  // Memory only: IPs are never written to the database or logs.
  const buckets = new Map();
  return {
    hit(key, max, windowMs) {
      if (!enabled) return;
      const t = now();
      const bucket = buckets.get(key);
      if (!bucket || bucket.reset <= t) { buckets.set(key, { count: 1, reset: t + windowMs }); return; }
      if (++bucket.count > max) throw new ApiError(429, 'too_many_attempts', 'Too many attempts. Wait a few minutes.');
    },
    sweep() { for (const [key, bucket] of buckets) if (bucket.reset <= now()) buckets.delete(key); },
  };
}

export async function serveStatic(root, pathname, res) {
  const relative = pathname === '/' ? 'index.html' : pathname.slice(1);
  const file = path.resolve(root, relative);
  const type = TYPES[path.extname(file)];
  if (!type || !file.startsWith(root + path.sep) || relative.includes('\0')) return false;
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return false;
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': info.size, 'Cache-Control': type === TYPES['.woff2'] ? 'public, max-age=604800' : 'no-cache', ...SECURITY_HEADERS });
  createReadStream(file).pipe(res);
  return true;
}