import { nearbyFiles } from './commons';
import { I18nError } from './i18n';
import { wmFetch } from './http';
import type { Item } from './types';

/**
 * Commons category help for uploads: suggest, search and check categories.
 * Everything here reads public data (Wikidata and Commons APIs), no login needed.
 * Category names are used WITHOUT the "Category:" prefix, with spaces.
 */

export interface CatOpts { fetch?: typeof fetch; }
export type Source = 'item' | 'neighbors' | 'place';
export interface Suggestion { name: string; source: Source; count?: number; preselect: boolean; }
export interface CatInfo { name: string; exists: boolean; softRedirect: boolean; parents: string[]; }

const COMMONS = 'https://commons.wikimedia.org/w/api.php';
const WIKIDATA = 'https://www.wikidata.org/w/api.php';

async function api(base: string, params: Record<string, string>, opts: CatOpts): Promise<any> {
  const q = new URLSearchParams({ format: 'json', origin: '*', ...params });
  const r = await (opts.fetch ?? wmFetch)(`${base}?${q}`);
  if (!r.ok) throw new I18nError('err.http', { host: new URL(base).hostname, status: r.status });
  return r.json();
}

const cat = (n: string) => `Category:${n}`;
const bare = (t: string) => t.replace(/^Category:/i, '').replace(/_/g, ' ').trim();

/** Categories that describe the photographer or workflow, not the subject. Not useful as suggestions. */
const NOISE = /^(Photographs|Images|Pictures|Files|Media|Videos?) (by|from|of user|contributed|needing|taken|uploaded)|^(Quality|Featured|Valued) |^Uploaded |^Taken with|^CC-|^Self-published|^License|^Cameras? |^\d{4} (in|photographs)|^Files? (with|missing|needing)|^Photographs? by|^Wiki Loves/i;

export const isNoise = (name: string) => NOISE.test(name);

/** Check names against Commons: exists? category-redirect? direct parent categories? (max 50 names per call) */
export async function checkCategories(names: string[], opts: CatOpts = {}): Promise<CatInfo[]> {
  const unique = [...new Set(names.map(bare))].filter(Boolean).slice(0, 50);
  if (!unique.length) return [];
  const d = await api(COMMONS, {
    action: 'query', titles: unique.map(cat).join('|'), prop: 'categories|templates',
    cllimit: 'max', tllimit: 'max', tltemplates: 'Template:Category redirect',
  }, opts);
  // Titles come back normalised (underscores, capitalised first letter). Map our input to the result.
  const norm = new Map<string, string>();
  for (const n of d.query?.normalized ?? []) norm.set(n.from, n.to);
  const pages: Record<string, any> = {};
  for (const p of Object.values<any>(d.query?.pages ?? {})) pages[p.title] = p;
  return unique.map(name => {
    const t = norm.get(cat(name)) ?? cat(name);
    const p = pages[t];
    return {
      name: p ? bare(p.title) : name,
      exists: !!p && p.missing === undefined,
      softRedirect: !!p?.templates?.length,
      parents: (p?.categories ?? []).map((c: any) => bare(c.title)),
    };
  });
}

/** Prefix search over real Commons categories, for the "search more" box. */
export async function searchCategories(q: string, opts: CatOpts = {}): Promise<string[]> {
  const term = q.trim();
  if (term.length < 2) return [];
  const d = await api(COMMONS, { action: 'query', list: 'prefixsearch', pssearch: term, psnamespace: '14', pslimit: '8' }, opts);
  return (d.query?.prefixsearch ?? []).map((x: any) => bare(x.title));
}

/** Selected categories where one is a direct parent of another. Keep the specific (child) one. */
export function findRedundant(selected: CatInfo[]): { parent: string; child: string }[] {
  const out: { parent: string; child: string }[] = [];
  for (const c of selected) for (const p of c.parents) {
    if (selected.some(s => s.name === p)) out.push({ parent: p, child: c.name });
  }
  return out;
}

/** Commons category of the item (P373 or Commons sitelink) and of the place it is in (P131). */
const wdCache = new Map<string, Promise<{ item: string[]; place: string[] }>>();
/** Memoised per item, so the sheet's link and the category picker share one lookup. */
function wikidataCategories(qid: string, opts: CatOpts): Promise<{ item: string[]; place: string[] }> {
  if (!wdCache.has(qid)) {
    const p = fetchWikidataCategories(qid, opts);
    wdCache.set(qid, p);
    p.catch(() => wdCache.delete(qid));
  }
  return wdCache.get(qid)!;
}

/** The item's own Commons category (P373 or Commons sitelink), or null if it has none. */
export async function itemCommonsCategory(qid: string, opts: CatOpts = {}): Promise<string | null> {
  return (await wikidataCategories(qid, opts)).item[0] ?? null;
}

async function fetchWikidataCategories(qid: string, opts: CatOpts): Promise<{ item: string[]; place: string[] }> {
  const d = await api(WIKIDATA, { action: 'wbgetentities', ids: qid, props: 'claims|sitelinks', sitefilter: 'commonswiki' }, opts);
  const e = d.entities?.[qid] ?? {};
  const val = (c: any) => c.mainsnak?.datavalue?.value;
  const item: string[] = (e.claims?.P373 ?? []).map(val).filter(Boolean).map(String);
  const site = e.sitelinks?.commonswiki?.title as string | undefined;
  if (site?.startsWith('Category:')) item.push(bare(site));
  const placeIds: string[] = (e.claims?.P131 ?? []).map((c: any) => val(c)?.id).filter(Boolean).slice(0, 3);
  let place: string[] = [];
  if (placeIds.length) {
    const pd = await api(WIKIDATA, { action: 'wbgetentities', ids: placeIds.join('|'), props: 'claims' }, opts);
    place = Object.values<any>(pd.entities ?? {}).flatMap(pe => (pe.claims?.P373 ?? []).map(val) as unknown[]).filter(Boolean).map(String);
  }
  return { item: [...new Set<string>(item)], place: [...new Set<string>(place)] };
}

/**
 * Suggest categories for a photo of `it`. Ranked: the item's own Commons category, then categories shared by
 * photos already taken at the spot, then the place (as a broader hint, never preselected).
 * Only categories that exist on Commons are returned.
 */
export async function suggestCategories(it: Pick<Item, 'qid' | 'lat' | 'lon'>, opts: CatOpts = {}): Promise<Suggestion[]> {
  const [wd, near] = await Promise.all([
    wikidataCategories(it.qid, opts).catch(() => ({ item: [], place: [] })),
    nearbyFiles(it.lat, it.lon, 100, 12, opts.fetch).catch(() => []),
  ]);

  const freq = new Map<string, number>();
  for (const f of near) for (const c of new Set(f.categories)) if (!isNoise(c)) freq.set(c, (freq.get(c) ?? 0) + 1);
  // With the item's own category known, only keep neighbour categories that several photos agree on (less noise).
  const minShared = wd.item.length ? 2 : 1;
  const neighbors = [...freq.entries()].filter(([, n]) => n >= minShared).sort((a, b) => b[1] - a[1]).slice(0, 5);

  const cands = new Map<string, Suggestion>();
  const add = (name: string, source: Source, count?: number) => {
    if (!cands.has(name)) cands.set(name, { name, source, count, preselect: false });
  };
  wd.item.forEach(n => add(n, 'item'));
  neighbors.forEach(([n, c]) => add(n, 'neighbors', c));
  wd.place.forEach(n => add(n, 'place'));

  const info = new Map((await checkCategories([...cands.keys()], opts).catch(() => [])).map(i => [i.name, i]));
  const valid = [...cands.values()].filter(s => {
    const i = info.get(s.name);
    return !i || (i.exists && !i.softRedirect);   // if the check itself failed, keep the candidate
  });

  // Preselect: the item's own category; else the neighbours' top category when at least two photos agree.
  const hasItem = valid.some(s => s.source === 'item');
  for (const s of valid) {
    if (s.source === 'item') s.preselect = true;
    else if (!hasItem && s.source === 'neighbors' && (s.count ?? 0) >= 2 && s === valid.find(x => x.source === 'neighbors')) s.preselect = true;
  }
  const rank: Record<Source, number> = { item: 0, neighbors: 1, place: 2 };
  return valid.sort((a, b) => rank[a.source] - rank[b.source] || (b.count ?? 0) - (a.count ?? 0));
}

/** Wikitext lines for the categories of a file page. With no category, the standard maintenance template is used. */
export function categoryWikitext(categories: string[], date: Date = new Date()): string {
  if (categories.length) return categories.map(c => `[[Category:${bare(c)}]]`).join('\n');
  const month = date.toLocaleString('en', { month: 'long' });
  return `{{Uncategorized|year=${date.getFullYear()}|month=${month}|day=${date.getDate()}}}`;
}
