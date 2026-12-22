import { createHash } from 'node:crypto';
import { sqlite } from './db';

/**
 * Protection against misuse of the upload feature. The in-memory rate limits in security.ts stop bursts, but they
 * forget everything on a restart. This module keeps a small ledger in the database, so that
 *  - one account cannot upload more than a daily number of photos,
 *  - the whole service has a daily ceiling (a circuit breaker if something goes wrong or is attacked),
 *  - the same photo is not uploaded twice,
 *  - the operator can block accounts (BLOCKED_USERS) and can see who uploaded what.
 * The ledger holds the account name, a time, the Commons file name, the item and a hash of the photo. Never the photo.
 */
sqlite.exec(`CREATE TABLE IF NOT EXISTS uploads (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, at INTEGER NOT NULL,
  sha256 TEXT NOT NULL, filename TEXT NOT NULL, qid TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS uploads_user_at ON uploads (user, at);
CREATE INDEX IF NOT EXISTS uploads_sha ON uploads (sha256);`);

const DAY = 24 * 3600_000;
const norm = (s: string) => s.replace(/_/g, ' ').trim().toLowerCase();
const num = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 && process.env[name]?.trim() ? Math.floor(n) : fallback;
};

/** Photos one account may upload per 24 hours. 0 turns uploads off for everybody. */
export const dailyLimitPerUser = () => num('UPLOAD_DAILY_LIMIT', 40);
/** Photos the whole service accepts per 24 hours. */
export const dailyLimitGlobal = () => num('UPLOAD_DAILY_LIMIT_GLOBAL', 600);

/** Accounts the operator has blocked: BLOCKED_USERS="Name one, Name_two". Spelling of spaces, underscores and case does not matter. */
export function isBlocked(user: string): boolean {
  const list = (process.env.BLOCKED_USERS ?? '').split(',').map(norm).filter(Boolean);
  return list.includes(norm(user));
}

export const photoHash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

const since = (ms: number) => Date.now() - ms;
export const uploadsLastDay = (user: string): number =>
  (sqlite.prepare('SELECT COUNT(*) AS n FROM uploads WHERE user = ? AND at > ?').get(norm(user), since(DAY)) as { n: number }).n;
export const uploadsLastDayAll = (): number =>
  (sqlite.prepare('SELECT COUNT(*) AS n FROM uploads WHERE at > ?').get(since(DAY)) as { n: number }).n;

/** Why this upload must wait, or null when it may go ahead. */
export function uploadRefusal(user: string): 'blocked' | 'daily' | 'global' | null {
  if (isBlocked(user)) return 'blocked';
  if (uploadsLastDay(user) >= dailyLimitPerUser()) return 'daily';
  if (uploadsLastDayAll() >= dailyLimitGlobal()) return 'global';
  return null;
}

/** Has exactly this photo been uploaded through GapMap before (by anybody)? */
export const alreadyUploaded = (hash: string): boolean =>
  !!sqlite.prepare('SELECT 1 FROM uploads WHERE sha256 = ? LIMIT 1').get(hash);

/** Remember a finished upload. Called only after Commons accepted it, so failed attempts never use up the allowance. */
export function recordUpload(user: string, hash: string, filename: string, qid: string) {
  sqlite.prepare('INSERT INTO uploads (user, at, sha256, filename, qid) VALUES (?, ?, ?, ?, ?)').run(norm(user), Date.now(), hash, filename, qid);
  sqlite.prepare('DELETE FROM uploads WHERE at < ?').run(since(400 * DAY));            // the ledger is not an archive
}
