import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { USER_AGENT } from './ua';
import { createSession, destroySession, sessionUser } from './sessions';
import { securityLog } from './log';
import { OAUTH_REST, saveTokens, type TokenAnswer } from './tokens';

const REST = OAUTH_REST;
const SECRET = process.env.SESSION_SECRET ?? 'dev-secret';
if (process.env.NODE_ENV === 'production' && (!process.env.SESSION_SECRET || process.env.SESSION_SECRET === 'change-me' || process.env.SESSION_SECRET.length < 24)) {
  throw new Error('Set SESSION_SECRET to a long random value (at least 24 characters) in production: openssl rand -base64 32');
}
/** The public address of the site (scheme, host and port, no path). A mistake here must stop the server at start-up. */
function readBaseUrl(): string {
  const raw = process.env.BASE_URL ?? 'http://localhost:5173';
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('not http(s)');
    return u.origin;
  } catch {
    throw new Error(`BASE_URL must be a full address such as https://gapmap.example.org (got "${raw}")`);
  }
}
export const BASE_URL = readBaseUrl();
export const secure = BASE_URL.startsWith('https:');
if (process.env.NODE_ENV === 'production' && !secure && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE_URL)) {
  throw new Error('In production BASE_URL must use https (login cookies and the Wikimedia login need it).');
}

/** With HTTPS the "__Host-" prefix makes browsers refuse the cookie unless it is Secure, on "/", and without a Domain. */
const cookieName = (n: string) => (secure ? `__Host-${n}` : n);
export const SESSION_COOKIE = cookieName('gm_session');
const PKCE_COOKIE = cookieName('gm_pkce');
const SESSION_SECONDS = 30 * 24 * 3600;

const b64 = (b: Buffer) => b.toString('base64url');
const sign = (v: string) => b64(createHmac('sha256', SECRET).update(v).digest());
const safeEqual = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const cookieOptions = (maxAge: number) => ({ httpOnly: true, sameSite: 'Lax' as const, secure, path: '/', maxAge });

/** Short-lived signed cookie for the login handshake (the PKCE verifier and state). */
function setSigned(c: Context, name: string, value: string, maxAge: number) {
  const payload = b64(Buffer.from(value));
  setCookie(c, name, `${payload}.${sign(payload)}`, cookieOptions(maxAge));
}
function getSigned(c: Context, name: string): string | null {
  const raw = getCookie(c, name);
  const [p, s] = raw?.split('.') ?? [];
  if (!p || !s || !safeEqual(s, sign(p))) return null;
  return Buffer.from(p, 'base64url').toString();
}

export const currentUser = (c: Context): string | null => sessionUser(getCookie(c, SESSION_COOKIE));

/** Log in: a brand new session replaces any old one (so nobody can plant a session id before login). */
function startSession(c: Context, user: string, maxAge = SESSION_SECONDS) {
  destroySession(getCookie(c, SESSION_COOKIE));
  setCookie(c, SESSION_COOKIE, createSession(user), cookieOptions(maxAge));
}

export function login(c: Context) {
  const clientId = process.env.WM_CLIENT_ID;
  if (!clientId) return c.text('WM_CLIENT_ID is not set. See .env.example.', 500);
  const verifier = b64(randomBytes(32));
  const state = b64(randomBytes(16));
  setSigned(c, PKCE_COOKIE, JSON.stringify({ verifier, state }), 600);
  const q = new URLSearchParams({
    response_type: 'code', client_id: clientId, state,
    redirect_uri: `${BASE_URL}/api/auth/callback`,
    code_challenge: b64(createHash('sha256').update(verifier).digest()),
    code_challenge_method: 'S256',
  });
  return c.redirect(`${REST}/oauth2/authorize?${q}`);
}

const fail = (c: Context, reason: string, status: 400 | 502 = 400) => {
  securityLog('login_failed', { reason });
  deleteCookie(c, PKCE_COOKIE, { path: '/', secure });
  return c.text('Login failed. Please try again.', status);
};

export async function callback(c: Context) {
  const raw = getSigned(c, PKCE_COOKIE);
  const code = c.req.query('code');
  const returned = c.req.query('state');
  if (!raw || !code || !returned) return fail(c, 'missing_handshake');
  let pk: { verifier?: string; state?: string };
  try { pk = JSON.parse(raw); } catch { return fail(c, 'bad_handshake'); }
  if (!pk.verifier || !pk.state || !safeEqual(pk.state, returned)) return fail(c, 'state_mismatch');

  const body = new URLSearchParams({
    grant_type: 'authorization_code', code, code_verifier: pk.verifier,
    client_id: process.env.WM_CLIENT_ID!, redirect_uri: `${BASE_URL}/api/auth/callback`,
  });
  if (process.env.WM_CLIENT_SECRET) body.set('client_secret', process.env.WM_CLIENT_SECRET);
  const timeout = { signal: AbortSignal.timeout(10_000) };
  let username: unknown;
  let answer: TokenAnswer;
  try {
    const tok = await fetch(`${REST}/oauth2/access_token`, { method: 'POST', body, headers: { 'User-Agent': USER_AGENT }, ...timeout });
    if (!tok.ok) return fail(c, 'token_exchange', 502);
    answer = await tok.json() as TokenAnswer;
    const access_token = answer.access_token;
    if (typeof access_token !== 'string' || !access_token) return fail(c, 'no_token', 502);
    const prof = await fetch(`${REST}/oauth2/resource/profile`, { headers: { Authorization: `Bearer ${access_token}`, 'User-Agent': USER_AGENT }, ...timeout });
    if (!prof.ok) return fail(c, 'profile', 502);
    username = ((await prof.json()) as { username?: unknown }).username;
  } catch { return fail(c, 'network', 502); }

  // Only a plausible Wikimedia username becomes a session (no control characters, sane length).
  if (typeof username !== 'string' || !username.trim() || username.length > 100 || /[\u0000-\u001f\u007f]/.test(username)) return fail(c, 'bad_username', 502);
  startSession(c, username);
  saveTokens(username, answer);               // after the session exists: ending the old session must not delete the new tokens
  deleteCookie(c, PKCE_COOKIE, { path: '/', secure });
  securityLog('login', { user: username });
  return c.redirect('/');
}

export function logout(c: Context) {
  destroySession(getCookie(c, SESSION_COOKIE));
  deleteCookie(c, SESSION_COOKIE, { path: '/', secure });
  return c.json({ ok: true });
}

/**
 * Local development only: log in as a made-up user without Wikimedia, so features that need an account can be
 * tried before OAuth is set up. Off unless DEV_LOGIN=1, never in production, and only for requests that come from
 * this computer itself (not through a network address).
 */
export function devLoginEnabled(c: Context): boolean {
  if (process.env.DEV_LOGIN !== '1' || process.env.NODE_ENV === 'production') return false;
  const isLoopback = (a: string | undefined) => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
  // Behind the development web server (vite) the socket is always local. That server says whether the browser was.
  const via = c.req.header('x-gapmap-client-local');
  if (via !== undefined && via !== '1') return false;
  return isLoopback((c.env as any)?.incoming?.socket?.remoteAddress);
}

export function devLogin(c: Context) {
  if (!devLoginEnabled(c)) return c.text('Not found.', 404);
  const name = (c.req.query('user') ?? 'dev-user').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'dev-user';
  startSession(c, name, 24 * 3600);
  return c.redirect('/');
}
