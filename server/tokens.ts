import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { sqlite } from './db';
import { USER_AGENT } from './ua';
import { securityLog } from './log';

/**
 * The Wikimedia access of each logged-in person, kept so that an upload can be made in their name.
 *
 * What is kept: the OAuth access token and the refresh token the login returned. They allow uploads and edits as that
 * person, so they are treated like passwords:
 *  - encrypted at rest with AES-256-GCM, the key (TOKEN_KEY) lives in the server's environment and never in the database,
 *  - each record is bound to its account name (as authenticated data), so a record cannot be moved to another account,
 *  - never sent to the browser, never logged, never part of an error message,
 *  - deleted as soon as the person has no login left on this server (see sessions.ts) and when Wikimedia refuses to renew them.
 * Without a valid TOKEN_KEY nothing is stored and uploads are simply not offered.
 */
export const OAUTH_REST = 'https://meta.wikimedia.org/w/rest.php';

sqlite.exec(`CREATE TABLE IF NOT EXISTS wm_tokens (
  user TEXT PRIMARY KEY, blob TEXT NOT NULL, updated INTEGER NOT NULL
)`);

interface Stored { access: string; refresh: string | null; expiresAt: number }

/* ------------------------------------------------------------------ key and encryption */

let keyCache: { raw: string; key: Buffer | null } | null = null;
/** The 32-byte key from TOKEN_KEY (64 hex characters or base64), or null when it is not set. A set but broken value is an error. */
function tokenKey(): Buffer | null {
  const raw = process.env.TOKEN_KEY?.trim() ?? '';
  if (keyCache && keyCache.raw === raw) return keyCache.key;
  let key: Buffer | null = null;
  if (raw) {
    key = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
    if (key.length !== 32) throw new Error('TOKEN_KEY must be 32 random bytes, as 64 hex characters or base64: openssl rand -base64 32');
  }
  keyCache = { raw, key };
  return key;
}
/** Checked at start-up so a broken key stops the server instead of failing on the first upload. */
export function checkTokenKey() {
  const key = tokenKey();
  if (!key && process.env.NODE_ENV === 'production') console.warn('[gapmap] TOKEN_KEY is not set: people can log in, but uploads stay off. Create one with: openssl rand -base64 32');
}
export const storageEnabled = () => tokenKey() !== null;

function seal(user: string, value: Stored, key: Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(user));
  const ct = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  return `v1.${Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url')}`;
}
function open(user: string, blob: string, key: Buffer): Stored | null {
  try {
    if (!blob.startsWith('v1.')) return null;
    const raw = Buffer.from(blob.slice(3), 'base64url');
    const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    d.setAAD(Buffer.from(user));
    d.setAuthTag(raw.subarray(12, 28));
    const v = JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8')) as Stored;
    return typeof v.access === 'string' && v.access && typeof v.expiresAt === 'number' ? v : null;
  } catch { return null; }                                  // wrong key, tampered or moved record: treat as "no access"
}

/* ------------------------------------------------------------------ storing and reading */

function put(user: string, v: Stored, key: Buffer) {
  sqlite.prepare('INSERT INTO wm_tokens (user, blob, updated) VALUES (?, ?, ?) ON CONFLICT(user) DO UPDATE SET blob = excluded.blob, updated = excluded.updated')
    .run(user, seal(user, v, key), Date.now());
}
const read = (user: string, key: Buffer): Stored | null => {
  const row = sqlite.prepare('SELECT blob FROM wm_tokens WHERE user = ?').get(user) as { blob: string } | undefined;
  return row ? open(user, row.blob, key) : null;
};

/** The answer of Wikimedia's token endpoint (the login and every renewal). */
export interface TokenAnswer { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown }

/** Keep what a login or a renewal returned. Does nothing without TOKEN_KEY or without a usable access token. */
export function saveTokens(user: string, a: TokenAnswer, now = Date.now()): boolean {
  const key = tokenKey();
  if (!key || typeof a.access_token !== 'string' || !a.access_token) return false;
  const ttl = typeof a.expires_in === 'number' && a.expires_in > 0 ? a.expires_in : 3600;
  put(user, { access: a.access_token, refresh: typeof a.refresh_token === 'string' && a.refresh_token ? a.refresh_token : null, expiresAt: now + ttl * 1000 }, key);
  return true;
}

export function deleteTokens(user: string) {
  sqlite.prepare('DELETE FROM wm_tokens WHERE user = ?').run(user);
}
/** Drop the tokens of everybody who has no login left. Called whenever logins end. */
export const deleteOrphanTokens = () => Number(sqlite.prepare('DELETE FROM wm_tokens WHERE user NOT IN (SELECT user FROM sessions)').run().changes);
export const deleteAllTokens = () => Number(sqlite.prepare('DELETE FROM wm_tokens').run().changes);

/** Is there something stored for this person? (No network, no decryption: used to decide whether to offer uploads.) */
export function hasTokens(user: string): boolean {
  return storageEnabled() && !!sqlite.prepare('SELECT 1 FROM wm_tokens WHERE user = ?').get(user);
}

/* ------------------------------------------------------------------ renewing */

const renewing = new Map<string, Promise<string | null>>();
const SLACK_MS = 60_000;                                     // renew a minute before it runs out

/**
 * A working access token for this person, renewed first when it is about to expire. Wikimedia hands out a new
 * refresh token with every renewal, so two renewals at once would burn the token: they share one request.
 * Returns null when there is nothing stored or Wikimedia refused (then the stored copy is dropped: log in again).
 */
export async function accessTokenFor(user: string, now = Date.now()): Promise<string | null> {
  const key = tokenKey();
  if (!key) return null;
  const have = read(user, key);
  if (!have) return null;
  if (have.expiresAt - SLACK_MS > now) return have.access;
  if (!have.refresh) { deleteTokens(user); return null; }
  const k = user;
  let job = renewing.get(k);
  if (!job) {
    job = renew(user, have.refresh, key).finally(() => renewing.delete(k));
    renewing.set(k, job);
  }
  return job;
}

async function renew(user: string, refresh: string, key: Buffer): Promise<string | null> {
  const clientId = process.env.WM_CLIENT_ID;
  if (!clientId) return null;
  const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId });
  if (process.env.WM_CLIENT_SECRET) body.set('client_secret', process.env.WM_CLIENT_SECRET);
  try {
    const r = await fetch(`${OAUTH_REST}/oauth2/access_token`, { method: 'POST', body, headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(10_000) });
    if (!r.ok) {
      securityLog('token_renew_refused', { user, status: r.status });
      if (r.status >= 400 && r.status < 500) deleteTokens(user);   // revoked or expired for good; a server error may pass, so keep it then
      return null;
    }
    const a = await r.json() as TokenAnswer;
    if (typeof a.access_token !== 'string' || !a.access_token) { deleteTokens(user); return null; }
    put(user, {
      access: a.access_token, refresh: typeof a.refresh_token === 'string' && a.refresh_token ? a.refresh_token : refresh,
      expiresAt: Date.now() + (typeof a.expires_in === 'number' && a.expires_in > 0 ? a.expires_in : 3600) * 1000,
    }, key);
    return a.access_token;
  } catch {
    securityLog('token_renew_failed', { user });                  // the network, not the token: keep the stored copy
    return null;
  }
}
