import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Campaign } from '../core/types';
import { campaignPath } from '../core/links';

/** Where the SQLite file lives. Tests point this at a temporary file. */
export const DB_PATH = process.env.GAPMAP_DB || 'data/gapmap.db';
mkdirSync(dirname(DB_PATH), { recursive: true, mode: 0o700 });
const db = new DatabaseSync(DB_PATH);
/** Settings for many simultaneous visitors: readers do not block the writer, and a busy database waits instead of failing. */
export const tuneConnection = (d: DatabaseSync) => d.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
tuneConnection(db);
try { chmodSync(DB_PATH, 0o600); } catch { /* best effort: the file holds usernames, so only the owner should read it */ }
export { db as sqlite };
db.exec(`CREATE TABLE IF NOT EXISTS campaigns (
  slug TEXT PRIMARY KEY, owner TEXT NOT NULL, json TEXT NOT NULL, created INTEGER NOT NULL
)`);

export const SLUG_RE = /^[A-Za-z0-9_-]{3,40}$/;

export function getCampaign(slug: string): Campaign | null {
  const r = db.prepare('SELECT json, owner FROM campaigns WHERE slug = ?').get(slug) as any;
  return r ? { ...JSON.parse(r.json), slug, owner: r.owner } : null;
}

/** Listed public campaigns only. Private maps and campaigns that are open only by link never appear in this list. */
export function listCampaigns(): Pick<Campaign, 'slug' | 'prefix' | 'title' | 'owner' | 'description' | 'cover'>[] {
  return (db.prepare('SELECT slug, owner, json FROM campaigns ORDER BY created DESC LIMIT 500').all() as any[])
    .map(r => ({ slug: r.slug, owner: r.owner, json: JSON.parse(r.json) }))
    .filter(r => !r.json.visibility || r.json.visibility === 'public')
    .slice(0, 200)
    .map(r => ({ slug: r.slug, owner: r.owner, title: r.json.title, ...(r.json.prefix ? { prefix: r.json.prefix } : {}), description: String(r.json.description ?? '').slice(0, 160), ...(r.json.cover ? { cover: String(r.json.cover) } : {}) }));
}

/** Addresses of every listed public campaign, for the sitemap. */
export function listPublicPaths(): string[] {
  return (db.prepare('SELECT slug, json FROM campaigns ORDER BY created DESC LIMIT 5000').all() as any[])
    .map(r => ({ slug: r.slug as string, json: JSON.parse(r.json) }))
    .filter(r => !r.json.visibility || r.json.visibility === 'public')
    .map(r => campaignPath({ slug: r.slug, prefix: r.json.prefix }));
}

/** Campaigns created by this user (listed or only by link; their private maps are separate). */
export function listOwned(user: string): Pick<Campaign, 'slug' | 'prefix' | 'title' | 'visibility'>[] {
  return (db.prepare('SELECT slug, json FROM campaigns WHERE owner = ? ORDER BY created DESC').all(user) as any[])
    .map(r => ({ slug: r.slug, json: JSON.parse(r.json) }))
    .filter(r => r.json.visibility !== 'private')
    .map(r => ({ slug: r.slug, title: r.json.title, ...(r.json.prefix ? { prefix: r.json.prefix } : {}), ...(r.json.visibility === 'unlisted' ? { visibility: 'unlisted' as const } : {}) }));
}

/** A user's own private maps. */
export function listMaps(user: string): Pick<Campaign, 'slug' | 'title'>[] {
  return (db.prepare('SELECT slug, json FROM campaigns WHERE owner = ? ORDER BY created DESC').all(user) as any[])
    .map(r => ({ slug: r.slug, json: JSON.parse(r.json) }))
    .filter(r => r.json.visibility === 'private')
    .map(r => ({ slug: r.slug, title: r.json.title }));
}

/** Change a private map of this user. `fn` returns the new map, or a string with the reason it was refused. */
export function mutateMap(slug: string, user: string, fn: (c: Campaign) => Campaign | string): Campaign | string | null {
  const c = getCampaign(slug);
  if (!c || c.owner !== user || c.visibility !== 'private') return null;
  const next = fn(c);
  if (typeof next === 'string') return next;
  saveCampaign(next, user);
  return next;
}

export function saveCampaign(c: Campaign, user: string): 'created' | 'updated' | 'forbidden' {
  const existing = db.prepare('SELECT owner FROM campaigns WHERE slug = ?').get(c.slug) as any;
  const { slug, owner, ...rest } = c;
  const json = JSON.stringify(rest);
  if (!existing) {
    db.prepare('INSERT INTO campaigns (slug, owner, json, created) VALUES (?,?,?,?)').run(slug, user, json, Date.now());
    return 'created';
  }
  if (existing.owner !== user) return 'forbidden';
  db.prepare('UPDATE campaigns SET json = ? WHERE slug = ?').run(json, slug);
  return 'updated';
}

export function deleteCampaign(slug: string, user: string): boolean {
  const r = db.prepare('DELETE FROM campaigns WHERE slug = ? AND owner = ?').run(slug, user);
  return Number(r.changes) > 0;
}
