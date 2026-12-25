import { createHash, randomBytes } from 'node:crypto';
import { sqlite } from './db';
import { deleteAllTokens, deleteOrphanTokens, deleteTokens } from './tokens';

/**
 * Login sessions kept on the server.
 *
 * The browser only holds a random 256-bit token. The database holds a SHA-256 hash of it, so a leaked database
 * does not leak working logins. Sessions expire, can be ended by the user (log out) or by us (revocation), and a
 * fresh one is created at every login (no session fixation).
 */
const ABSOLUTE_MS = 30 * 24 * 3600_000;     // a login lasts at most 30 days
const IDLE_MS = 14 * 24 * 3600_000;         // and ends after 14 days without use
const TOUCH_MS = 10 * 60_000;               // "last seen" is written at most every 10 minutes
const MAX_PER_USER = 10;                    // older logins of a user are dropped beyond this

sqlite.exec(`CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY, user TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, last_seen INTEGER NOT NULL
); CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user);`);

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export function createSession(user: string): string {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  sqlite.prepare('INSERT INTO sessions (id_hash, user, created, expires, last_seen) VALUES (?,?,?,?,?)').run(hash(token), user, now, now + ABSOLUTE_MS, now);
  sqlite.prepare(`DELETE FROM sessions WHERE user = ? AND id_hash NOT IN (SELECT id_hash FROM sessions WHERE user = ? ORDER BY created DESC, rowid DESC LIMIT ?)`).run(user, user, MAX_PER_USER);
  return token;
}

/** The user this token belongs to, or null when it is unknown, expired or idle for too long. */
export function sessionUser(token: string | undefined | null): string | null {
  if (!token || token.length < 40 || token.length > 64) return null;
  const row = sqlite.prepare('SELECT user, expires, last_seen FROM sessions WHERE id_hash = ?').get(hash(token)) as { user: string; expires: number; last_seen: number } | undefined;
  if (!row) return null;
  const now = Date.now();
  if (row.expires <= now || now - row.last_seen > IDLE_MS) { destroySession(token); return null; }
  if (now - row.last_seen > TOUCH_MS) sqlite.prepare('UPDATE sessions SET last_seen = ? WHERE id_hash = ?').run(now, hash(token));
  return row.user;
}

export function destroySession(token: string | undefined | null) {
  if (!token) return;
  sqlite.prepare('DELETE FROM sessions WHERE id_hash = ?').run(hash(token));
  deleteOrphanTokens();                    // the Wikimedia access goes with the last login of a person
}

/** End every login of a user (revocation, for example after a suspected leak). */
export function destroyUserSessions(user: string): number {
  const n = Number(sqlite.prepare('DELETE FROM sessions WHERE user = ?').run(user).changes);
  deleteTokens(user);
  return n;
}

/** End every login of everybody (incident response: forces all users to log in again). */
export function destroyAllSessions(): number {
  const n = Number(sqlite.prepare('DELETE FROM sessions').run().changes);
  deleteAllTokens();
  return n;
}

export function pruneSessions(): number {
  const now = Date.now();
  const n = Number(sqlite.prepare('DELETE FROM sessions WHERE expires <= ? OR last_seen <= ?').run(now, now - IDLE_MS).changes);
  deleteOrphanTokens();
  return n;
}
setInterval(pruneSessions, 3600_000).unref();
pruneSessions();
