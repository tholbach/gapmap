import { statSync } from 'node:fs';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { sqlite, DB_PATH } from './db';
import { blockUser, blockedByEnv, isBlocked, normUser } from './abuse';
import { currentUser } from './auth';
import { securityLog } from './log';
import { t } from '../core/i18n';

/**
 * The operator's area: how GapMap is used and who did what, and a way to block an account.
 *
 * Operators are named in ADMIN_USERS (Wikimedia user names, comma separated). Everybody else, logged in or not, gets the answer
 * for a page that does not exist. What is kept is small on purpose and is named on the About page: per day which accounts were
 * active, how often each campaign was opened (no account, no address), and a ledger of photos linked to items.
 */
const DAY = 24 * 3600_000, KEEP_DAYS = 400;

sqlite.exec(`CREATE TABLE IF NOT EXISTS links (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, at INTEGER NOT NULL, qid TEXT NOT NULL, filename TEXT NOT NULL, existing INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS links_at ON links (at);
CREATE TABLE IF NOT EXISTS activity (day TEXT NOT NULL, user TEXT NOT NULL, PRIMARY KEY (day, user));
CREATE TABLE IF NOT EXISTS campaign_views (day TEXT NOT NULL, slug TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, slug));
CREATE TABLE IF NOT EXISTS visits (day TEXT NOT NULL, page TEXT NOT NULL, phone INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, page, phone));
CREATE TABLE IF NOT EXISTS referrers (day TEXT NOT NULL, host TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, host));`);

const dayOf = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);

export const isAdmin = (user: string | null): boolean =>
  !!user && (process.env.ADMIN_USERS ?? '').split(',').map(normUser).filter(Boolean).includes(normUser(user));

/** The account was seen today (one row per account and day, nothing else). */
const seen = new Set<string>();
export function touchActivity(user: string) {
  const key = `${dayOf()}\n${normUser(user)}`;
  if (seen.has(key)) return;
  if (seen.size > 5000) seen.clear();
  seen.add(key);
  sqlite.prepare('INSERT OR IGNORE INTO activity (day, user) VALUES (?, ?)').run(dayOf(), normUser(user));
  sqlite.prepare('DELETE FROM activity WHERE day < ?').run(dayOf(Date.now() - KEEP_DAYS * DAY));
}

export function countView(slug: string) {
  sqlite.prepare('INSERT INTO campaign_views (day, slug, n) VALUES (?, ?, 1) ON CONFLICT (day, slug) DO UPDATE SET n = n + 1').run(dayOf(), slug);
}

const PAGES = new Set(['map', 'campaign', 'campaigns', 'maps', 'private', 'editor', 'about']);

/**
 * Which website a visit came from, as a daily total per website name. Only the name is kept (no path, no query, no address of a
 * person), and only a plain website name: IP addresses, odd characters and the site's own name are dropped. At most 200 different
 * names a day, so nobody can fill the table by sending made-up names.
 */
const OWN = () => { try { return new URL(process.env.BASE_URL ?? '').hostname; } catch { return ''; } };
export function countReferrer(from: string | undefined) {
  const host = (from ?? '').trim().toLowerCase().replace(/^www\./, '');
  if (!/^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)+$/.test(host) || host.length > 100) return;
  if (/^[0-9.]+$/.test(host) || host === 'localhost' || host === OWN().replace(/^www\./, '')) return;
  const day = dayOf();
  const known = sqlite.prepare('SELECT 1 FROM referrers WHERE day = ? AND host = ?').get(day, host);
  if (!known && (one<{ n: number }>('SELECT COUNT(*) AS n FROM referrers WHERE day = ?', day)).n >= 200) return;
  sqlite.prepare('INSERT INTO referrers (day, host, n) VALUES (?, ?, 1) ON CONFLICT (day, host) DO UPDATE SET n = n + 1').run(day, host);
  sqlite.prepare('DELETE FROM referrers WHERE day < ?').run(dayOf(Date.now() - KEEP_DAYS * DAY));
}

/**
 * The app was opened. Only a daily total per kind of page and phone or computer is kept: no address, cookie or account,
 * so visitors cannot be told apart. Unknown page names and self-declared robots are not counted.
 */
export function countVisit(page: string | undefined, userAgent: string | undefined, from?: string) {
  const ua = userAgent ?? '';
  if (!page || !PAGES.has(page) || /bot|crawl|spider|preview/i.test(ua)) return;
  countReferrer(from);
  sqlite.prepare('INSERT INTO visits (day, page, phone, n) VALUES (?, ?, ?, 1) ON CONFLICT (day, page, phone) DO UPDATE SET n = n + 1')
    .run(dayOf(), page, /Mobi|Android/i.test(ua) ? 1 : 0);
  sqlite.prepare('DELETE FROM visits WHERE day < ?').run(dayOf(Date.now() - KEEP_DAYS * DAY));
}

/** A photo was set (or linked from Commons) as an item's image. */
export function recordLink(user: string, qid: string, filename: string, existing: boolean) {
  sqlite.prepare('INSERT INTO links (user, at, qid, filename, existing) VALUES (?, ?, ?, ?, ?)').run(normUser(user), Date.now(), qid, filename, existing ? 1 : 0);
  sqlite.prepare('DELETE FROM links WHERE at < ?').run(Date.now() - KEEP_DAYS * DAY);
}

const all = <T>(sql: string, ...args: (string | number)[]) => sqlite.prepare(sql).all(...args) as T[];
const one = <T>(sql: string, ...args: (string | number)[]) => sqlite.prepare(sql).get(...args) as T;

function summary(days: number) {
  const from = Date.now() - (days - 1) * DAY;
  const fromDay = dayOf(from);
  const byDay = (sql: string) => new Map(all<{ d: string; n: number }>(sql, from).map(r => [r.d, r.n]));
  const active = new Map(all<{ d: string; n: number }>('SELECT day AS d, COUNT(*) AS n FROM activity WHERE day >= ? GROUP BY day', fromDay).map(r => [r.d, r.n]));
  const views = new Map(all<{ d: string; n: number }>('SELECT day AS d, SUM(n) AS n FROM campaign_views WHERE day >= ? GROUP BY day', fromDay).map(r => [r.d, r.n]));
  const visits = new Map(all<{ d: string; n: number }>('SELECT day AS d, SUM(n) AS n FROM visits WHERE day >= ? GROUP BY day', fromDay).map(r => [r.d, r.n]));
  const uploads = byDay(`SELECT date(at / 1000, 'unixepoch') AS d, COUNT(*) AS n FROM uploads WHERE at >= ? GROUP BY d`);
  const links = byDay(`SELECT date(at / 1000, 'unixepoch') AS d, COUNT(*) AS n FROM links WHERE at >= ? GROUP BY d`);
  const list = [];
  for (let i = 0; i < days; i++) {
    const d = dayOf(from + i * DAY);
    list.push({ day: d, visits: visits.get(d) ?? 0, active: active.get(d) ?? 0, views: views.get(d) ?? 0, uploads: uploads.get(d) ?? 0, links: links.get(d) ?? 0 });
  }
  return list;
}

const csvCell = (v: unknown) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;                 // a spreadsheet must not run a cell as a formula
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export const adminApp = new Hono();
adminApp.use('*', async (c, next) => (isAdmin(currentUser(c)) ? next() : c.json({ error: t('srv.notFound', {}, 'en') }, 404)));

const limitOf = (c: Context) => Math.min(500, Math.max(1, Number(c.req.query('limit')) || 100));
const userFilter = (c: Context) => { const u = c.req.query('user'); return u ? normUser(u) : null; };

adminApp.get('/summary', c => {
  const days = summary(Math.min(KEEP_DAYS, Math.max(1, Number(c.req.query('days')) || 30)));
  const total = (sql: string) => one<{ n: number }>(sql).n;
  let dbBytes = 0; try { dbBytes = statSync(DB_PATH).size; } catch { /* in memory */ }
  const pages = all('SELECT page, SUM(n) AS n, SUM(n * phone) AS phones FROM visits WHERE day >= ? GROUP BY page ORDER BY n DESC', days[0].day);
  const referrers = all('SELECT host, SUM(n) AS n FROM referrers WHERE day >= ? GROUP BY host ORDER BY n DESC, host LIMIT 30', days[0].day);
  return c.json({
    days,
    pages,
    referrers,
    totals: {
      accounts: total('SELECT COUNT(DISTINCT user) AS n FROM activity'),
      campaigns: total('SELECT COUNT(*) AS n FROM campaigns'),
      uploads: total('SELECT COUNT(*) AS n FROM uploads'),
      links: total('SELECT COUNT(*) AS n FROM links'),
      uploads24h: total(`SELECT COUNT(*) AS n FROM uploads WHERE at > ${Date.now() - DAY}`),
      dbBytes,
    },
  });
});

adminApp.get('/uploads', c => {
  const u = userFilter(c);
  return c.json(all(`SELECT user, at, filename, qid FROM uploads ${u ? 'WHERE user = ?' : ''} ORDER BY at DESC LIMIT ${limitOf(c)}`, ...(u ? [u] : [])));
});

adminApp.get('/links', c => {
  const u = userFilter(c);
  return c.json(all(`SELECT user, at, filename, qid, existing FROM links ${u ? 'WHERE user = ?' : ''} ORDER BY at DESC LIMIT ${limitOf(c)}`, ...(u ? [u] : [])));
});

adminApp.get('/accounts', c => {
  const rows = all<{ user: string; lastSeen: string; uploads: number; links: number }>(`
    SELECT u.user, (SELECT MAX(day) FROM activity a WHERE a.user = u.user) AS lastSeen,
           (SELECT COUNT(*) FROM uploads x WHERE x.user = u.user) AS uploads, (SELECT COUNT(*) FROM links l WHERE l.user = u.user) AS links
    FROM (SELECT user FROM activity UNION SELECT user FROM uploads UNION SELECT user FROM links UNION SELECT user FROM sessions) u
    ORDER BY lastSeen DESC, u.user LIMIT 500`);
  const camps = new Map(all<{ owner: string; n: number }>('SELECT owner, COUNT(*) AS n FROM campaigns GROUP BY owner').map(r => [normUser(r.owner), r.n]));
  return c.json(rows.map(r => ({ ...r, campaigns: camps.get(r.user) ?? 0, blocked: isBlocked(r.user), blockedByConfig: blockedByEnv(r.user) })));
});

adminApp.post('/block', async c => {
  const admin = currentUser(c)!;
  const b: any = await c.req.json().catch(() => null);
  const user = typeof b?.user === 'string' ? normUser(b.user) : '';
  if (!user || user.length > 100 || typeof b?.blocked !== 'boolean') return c.json({ error: 'bad request' }, 400);
  if (isAdmin(user)) return c.json({ error: 'An operator cannot be blocked here.' }, 400);
  blockUser(user, b.blocked);
  securityLog('admin_block', { admin, user, blocked: b.blocked });
  return c.json({ user, blocked: isBlocked(user), blockedByConfig: blockedByEnv(user) });
});

adminApp.get('/export/:file', c => {
  const what = c.req.param('file').replace(/\.csv$/, '');
  if (what !== 'uploads' && what !== 'links') return c.json({ error: 'Not found.' }, 404);
  const rows = what === 'uploads'
    ? all<any>('SELECT user, at, filename, qid FROM uploads ORDER BY at DESC')
    : all<any>('SELECT user, at, filename, qid, existing FROM links ORDER BY at DESC');
  const head = what === 'uploads' ? ['time', 'account', 'file', 'item'] : ['time', 'account', 'file', 'item', 'existing_commons_photo'];
  const lines = rows.map(r => [new Date(r.at).toISOString(), r.user, r.filename, r.qid, ...(what === 'links' ? [r.existing ? 'yes' : 'no'] : [])].map(csvCell).join(','));
  securityLog('admin_export', { admin: currentUser(c), what });
  return c.body([head.join(','), ...lines].join('\n') + '\n', 200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="gapmap-${what}.csv"`, 'Cache-Control': 'no-store' });
});
