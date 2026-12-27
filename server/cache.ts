import { DatabaseSync } from 'node:sqlite';
import { tuneConnection } from './db';
import { fetchLabels, loadItems } from '../core/sparql';
import type { Campaign, Item } from '../core/types';
import { wdFetch } from './wdqs';
import { I18nError, errText, type Lang } from '../core/i18n';
import { Lru } from './lru';

const db = new DatabaseSync(process.env.GAPMAP_DB || 'data/gapmap.db');
tuneConnection(db);
db.exec(`CREATE TABLE IF NOT EXISTS item_cache (
  slug TEXT PRIMARY KEY, signature TEXT NOT NULL, items TEXT NOT NULL,
  updated INTEGER NOT NULL, error TEXT, last_attempt INTEGER NOT NULL
)`);

export const TTL_MS = 30 * 60 * 1000;      // refresh in the background after 30 minutes
const MIN_RETRY_MS = 60 * 1000;            // never hit Wikidata more than once a minute per campaign
const FAIL_RETRY_MS = 5 * 60 * 1000;       // a campaign that has never worked is retried at most every 5 minutes
export const MAX_ITEMS = 20000;

/**
 * `itemsJson()` gives the stored JSON text of the item list (never parsed per request: big campaigns have thousands of
 * items). It is a function so that answering "has it changed?" does not have to read the list at all.
 */
export interface CachedItems { itemsJson: () => string; updated: number; stale: boolean; error: string | null; }

/** The most requested lists stay in memory, keyed by when they were last refreshed (a refresh makes a new key). */
const jsonCache = new Lru<string>(40, 128 * 1024 * 1024, s => s.length);
function loadItemsJson(slug: string, updated: number): string {
  const key = `${slug}:${updated}`;
  const hit = jsonCache.get(key);
  if (hit !== undefined) return hit;
  const row = db.prepare('SELECT items FROM item_cache WHERE slug = ?').get(slug) as { items: string } | undefined;
  const json = row?.items ?? '[]';
  jsonCache.set(key, json);
  return json;
}

/** Failures are stored with their message key, so they can be shown in the language of whoever asks later. */
const encodeErr = (e: unknown) => (e instanceof I18nError ? JSON.stringify({ key: e.key, vars: e.vars }) : (e as Error).message);
function decodeErr(s: string): Error {
  try { const o = JSON.parse(s); if (o?.key) return new I18nError(o.key, o.vars); } catch { /* plain text */ }
  return new Error(s);
}

const signature = (c: Pick<Campaign, 'sparql' | 'props' | 'items'>) => JSON.stringify([c.sparql, [...c.props].sort(), [...(c.items ?? [])].sort()]);

/** Run the campaign query and attach labels. Throws a readable Error on failure. */
export async function runCampaign(c: Pick<Campaign, 'sparql' | 'props' | 'items'>): Promise<Item[]> {
  // A campaign is a query, hand-picked items, or both. Duplicates collapse by Q-id.
  const found = new Map<string, Item>();
  if (c.sparql?.trim()) {
    for (const it of await loadItems({ kind: 'campaign', sparql: c.sparql }, c.props, { fetch: wdFetch })) found.set(it.qid, it);
  }
  if (c.items?.length) {
    const values = `SELECT ?item WHERE { VALUES ?item { ${c.items.map(q => `wd:${q}`).join(' ')} } }`;
    for (const it of await loadItems({ kind: 'campaign', sparql: values }, c.props, { fetch: wdFetch })) found.set(it.qid, it);
  }
  const items = [...found.values()];
  if (items.length > MAX_ITEMS) throw new I18nError('err.maxItems', { n: items.length, max: MAX_ITEMS });
  const labels = await fetchLabels(items.map(i => i.qid), { fetch: wdFetch }).catch(() => ({} as Record<string, string>));
  for (const it of items) it.label = labels[it.qid] ?? it.qid;
  return items;
}

const inflight = new Map<string, Promise<void>>();

/** Refresh one campaign's cache. Concurrent calls for the same campaign share one run. */
export function refresh(c: Campaign): Promise<void> {
  const running = inflight.get(c.slug);
  if (running) return running;
  const p = (async () => {
    try {
      const items = await runCampaign(c);
      const now = Date.now();
      db.prepare(`INSERT INTO item_cache (slug, signature, items, updated, error, last_attempt) VALUES (?,?,?,?,NULL,?)
        ON CONFLICT(slug) DO UPDATE SET signature=excluded.signature, items=excluded.items, updated=excluded.updated, error=NULL, last_attempt=excluded.last_attempt`)
        .run(c.slug, signature(c), JSON.stringify(items), now, now);
    } catch (e) {
      const msg = encodeErr(e);
      const now = Date.now(); // measured at the end of the attempt, so slow failures are not retried at once
      const had = db.prepare('UPDATE item_cache SET error = ?, last_attempt = ? WHERE slug = ?').run(msg, now, c.slug);
      if (!Number(had.changes)) {
        // No earlier result to fall back on: remember the failure so we do not retry in a tight loop.
        db.prepare(`INSERT INTO item_cache (slug, signature, items, updated, error, last_attempt) VALUES (?,?,?,?,?,?)`)
          .run(c.slug, signature(c), '[]', 0, msg, now);
      }
      throw e;
    } finally {
      inflight.delete(c.slug);
    }
  })();
  inflight.set(c.slug, p);
  p.catch(() => {});
  return p;
}

/** Store a result we already computed (used when a campaign is saved after its test run). */
export function storeResult(c: Campaign, items: Item[]) {
  const now = Date.now();
  db.prepare(`INSERT INTO item_cache (slug, signature, items, updated, error, last_attempt) VALUES (?,?,?,?,NULL,?)
    ON CONFLICT(slug) DO UPDATE SET signature=excluded.signature, items=excluded.items, updated=excluded.updated, error=NULL, last_attempt=excluded.last_attempt`)
    .run(c.slug, signature(c), JSON.stringify(items), now, now);
}

export function dropCache(slug: string) { db.prepare('DELETE FROM item_cache WHERE slug = ?').run(slug); }

/**
 * Items for a campaign. Always answers from the cache when there is one (possibly stale),
 * refreshing in the background. Only the very first load waits for Wikidata.
 */
export async function getItems(c: Campaign, lang: Lang = 'en'): Promise<CachedItems> {
  const meta = () => db.prepare('SELECT signature, updated, error, last_attempt FROM item_cache WHERE slug = ?').get(c.slug) as
    { signature: string; updated: number; error: string | null; last_attempt: number } | undefined;
  const row = meta();
  const sameQuery = row && row.signature === signature(c);
  const hasData = sameQuery && row.updated > 0;
  const now = Date.now();

  if (hasData) {
    const old = now - row.updated > TTL_MS;
    if (old && now - row.last_attempt > MIN_RETRY_MS) refresh(c).catch(() => {});
    return { itemsJson: () => loadItemsJson(c.slug, row.updated), updated: row.updated, stale: old || !!row.error, error: row.error ? errText(decodeErr(row.error), lang) : null };
  }
  if (sameQuery && row.error && now - row.last_attempt < FAIL_RETRY_MS) throw decodeErr(row.error);
  await refresh(c);
  const fresh = meta()!;
  return { itemsJson: () => loadItemsJson(c.slug, fresh.updated), updated: fresh.updated, stale: false, error: null };
}

/** The stored items of a campaign, for the server-rendered page. Never asks Wikidata; null if there is nothing yet. */
export function peekItems(c: Campaign): { updated: number; items: () => Item[] } | null {
  const row = db.prepare('SELECT signature, updated FROM item_cache WHERE slug = ?').get(c.slug) as { signature: string; updated: number } | undefined;
  if (!row || row.signature !== signature(c) || !row.updated) return null;
  return { updated: row.updated, items: () => JSON.parse(loadItemsJson(c.slug, row.updated)) as Item[] };
}

/** Seconds a user must wait before another forced refresh of this campaign (0 if allowed now). */
export function refreshWaitSeconds(slug: string): number {
  const row = db.prepare('SELECT last_attempt FROM item_cache WHERE slug = ?').get(slug) as any;
  return row ? Math.max(0, Math.ceil((MIN_RETRY_MS - (Date.now() - row.last_attempt)) / 1000)) : 0;
}
