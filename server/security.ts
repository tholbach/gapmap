import type { Context, MiddlewareHandler } from 'hono';
import { t } from '../core/i18n';
import { BASE_URL, currentUser, secure } from './auth';
import { langOf } from './lang';
import { securityLog } from './log';

/* ------------------------------------------------------------------ who is asking */

/**
 * The address of the visitor. Behind a reverse proxy the socket only shows the proxy, so with TRUST_PROXY=<number of
 * proxies in front of us> we read the entry our own proxy appended to X-Forwarded-For (counted from the right,
 * because everything left of it can be forged by the visitor). Without TRUST_PROXY the header is ignored.
 */
export function clientIp(c: Context): string {
  const hops = Math.max(0, Math.floor(Number(process.env.TRUST_PROXY ?? 0)) || 0);
  if (hops > 0) {
    const chain = (c.req.header('x-forwarded-for') ?? '').split(',').map(s => s.trim()).filter(Boolean);
    if (chain.length >= hops) return chain[chain.length - hops];
  }
  return ((c.env as any)?.incoming?.socket?.remoteAddress as string | undefined) ?? 'unknown';
}

/* ------------------------------------------------------------------ which Host we answer to */

/** In production only answer to our own address (and localhost for health checks), against Host header attacks. */
export const hostGuard: MiddlewareHandler = async (c, next) => {
  if (process.env.NODE_ENV !== 'production') return next();
  const host = (c.req.header('host') ?? '').toLowerCase();
  const allowed = [new URL(BASE_URL).host, ...(process.env.ALLOWED_HOSTS ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)];
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
  if (!host || !(local || allowed.includes(host))) {
    securityLog('bad_host', { host: host.slice(0, 100) });
    return c.text('Misdirected request.', 421);
  }
  return next();
};

/* ------------------------------------------------------------------ CSRF */

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Cross-site request forgery: SameSite cookies already stop most of it. On top of that, every request that changes
 * something must come from our own pages (Sec-Fetch-Site / Origin) and carry JSON, which a plain HTML form cannot send.
 */
export const csrfGuard: MiddlewareHandler = async (c, next) => {
  if (SAFE.has(c.req.method)) return next();
  const lang = langOf(c);
  const block = (why: string) => { securityLog('csrf_blocked', { why, ip: clientIp(c), path: new URL(c.req.url).pathname }); return c.json({ error: t('srv.badOrigin', {}, lang) }, 403); };

  const site = c.req.header('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return block('sec-fetch-site');
  const origin = c.req.header('origin');
  if (origin) {
    let ok = false;
    try { const o = new URL(origin); ok = o.origin === new URL(BASE_URL).origin || o.host === c.req.header('host'); } catch { /* "null" and junk are refused */ }
    if (!ok) return block('origin');
  }
  // Every real request with a body announces it (browsers also send "Content-Length: 0" for an empty POST, which is fine).
  const hasBody = Number(c.req.header('content-length') ?? 0) > 0 || c.req.header('transfer-encoding') !== undefined;
  if (new URL(c.req.url).pathname === '/api/upload') {
    // The photo upload is the one request that is not JSON. A cross-site HTML form can send multipart data, but it cannot add
    // a custom header, so requiring ours (and a multipart body) keeps forged uploads out.
    if (c.req.header('x-gapmap-upload') !== '1') return block('upload-header');
    if (!/^multipart\/form-data\b/i.test(c.req.header('content-type') ?? '')) return c.json({ error: t('srv.badContentType', {}, lang) }, 415);
    return next();
  }
  if (hasBody && !/^application\/json\b/i.test(c.req.header('content-type') ?? '')) return c.json({ error: t('srv.badContentType', {}, lang) }, 415);
  return next();
};

/* ------------------------------------------------------------------ rate limits */

interface Bucket { count: number; reset: number }
const buckets = new Map<string, Bucket>();
const MAX_KEYS = 100_000;

/** Count one hit. Returns how many seconds to wait when the limit is passed, else 0. */
export function hit(key: string, limit: number, windowMs: number): number {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset <= now) {
    if (!b && buckets.size >= MAX_KEYS) sweep(now);
    if (!b && buckets.size >= MAX_KEYS) return 1;            // table full of live entries: fail closed instead of growing
    b = { count: 0, reset: now + windowMs };
    buckets.set(key, b);
  }
  b.count++;
  return b.count > limit ? Math.max(1, Math.ceil((b.reset - now) / 1000)) : 0;
}
function sweep(now = Date.now()) { for (const [k, b] of buckets) if (b.reset <= now) buckets.delete(k); }
setInterval(sweep, 60_000).unref();
export const resetRateLimits = () => buckets.clear();

/** Per minute. Generous for real use (a page load is about a dozen requests), tight for floods and scripts. */
const SCALE = Math.max(1, Number(process.env.RATE_LIMIT_SCALE ?? 1) || 1);      // only the automated tests raise this
export const LIMITS = { read: 600 * SCALE, write: 60 * SCALE, auth: 20 * SCALE, expensive: 10 * SCALE, userWrite: 60 * SCALE, uploadPerHourUser: 20 * SCALE, uploadPerHourIp: 40 * SCALE, linkPerHourUser: 10 * SCALE };

export const rateLimit: MiddlewareHandler = async (c, next) => {
  const path = new URL(c.req.url).pathname;
  const ip = clientIp(c);
  const write = !SAFE.has(c.req.method);
  const checks: Array<[string, number]> = [];
  if (path.startsWith('/api/auth/')) checks.push([`auth:${ip}`, LIMITS.auth]);
  else if (write) {
    checks.push([`write:${ip}`, LIMITS.write]);
    const user = currentUser(c);
    if (user) checks.push([`userwrite:${user}`, LIMITS.userWrite]);
    // routes that can start a Wikidata query: testing a query, saving a campaign, refreshing one
    const startsQuery = path === '/api/test' || (/^\/api\/campaigns\/[^/]+(\/refresh)?$/.test(path) && c.req.method !== 'DELETE');
    if (startsQuery) checks.push([`expensive:${ip}`, LIMITS.expensive]);
  } else checks.push([`read:${ip}`, LIMITS.read]);

  for (const [key, limit] of checks) {
    const wait = hit(key, limit, 60_000);
    if (wait) {
      securityLog('rate_limited', { bucket: key.split(':')[0], ip, path });
      return c.json({ error: t('srv.rateLimited', {}, langOf(c)) }, 429, { 'Retry-After': String(wait) });
    }
  }
  return next();
};

/* ------------------------------------------------------------------ response headers */

/**
 * Content Security Policy for the pages we serve: only our own scripts and styles run, and the page may only talk to
 * the handful of services GapMap uses. (Inline styles are not allowed either: the interface uses classes.)
 */
export function contentSecurityPolicy(): string {
  // Commons pictures: Wikimedia serves thumbnails from thumb.wikimedia.org and originals from upload.wikimedia.org; Special:FilePath links start on commons.wikimedia.org and redirect there.
  const wikimedia = 'https://upload.wikimedia.org https://thumb.wikimedia.org https://commons.wikimedia.org';
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    `img-src 'self' data: blob: ${wikimedia} https://tiles.openfreemap.org`,
    "font-src 'self'",
    "connect-src 'self' https://query.wikidata.org https://www.wikidata.org https://commons.wikimedia.org https://tiles.openfreemap.org https://photon.komoot.io",
    "worker-src 'self' blob:", "child-src 'self' blob:", "manifest-src 'self'",   // the map library runs its worker from its own file
    "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'", "object-src 'none'",
    ...(secure ? ['upgrade-insecure-requests'] : []),
  ].join('; ');
}

const COMMON: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'geolocation=(self), camera=(), microphone=(), payment=(), usb=(), interest-cohort=()',
};

/** Adds protective headers to every response unless a route already set that header itself. */
export const securityHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  const api = new URL(c.req.url).pathname.startsWith('/api/');
  const add = (k: string, v: string) => { if (!c.res.headers.has(k)) c.res.headers.set(k, v); };
  for (const [k, v] of Object.entries(COMMON)) add(k, v);
  if (api) { add('Cache-Control', 'no-store'); add('Cross-Origin-Resource-Policy', 'same-origin'); }
  else add('Content-Security-Policy', contentSecurityPolicy());
  if (secure) add('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
};
