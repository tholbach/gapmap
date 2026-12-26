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
export interface SuggestOpts extends CatOpts {
  /** Year the photo was taken (from its EXIF data), for "<place> in <year>". */
  year?: number;
}
export type Source = 'item' | 'neighbors' | 'type' | 'place' | 'year';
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

/** Noise that can appear anywhere in the name: "September 2026 in Kraków", "... photographed in 2022", orthophotos. */
const NOISE_ANYWHERE = /\b(January|February|March|April|May|June|July|August|September|October|November|December) \d{4}\b|photographed in \d{4}|orthophotos?\b|^(People|Vehicles) in /i;

export const isNoise = (name: string) => NOISE.test(name) || NOISE_ANYWHERE.test(name);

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
interface WdInfo { item: string[]; place: string[]; typeIds: string[]; placeIds: string[]; }
const wdCache = new Map<string, Promise<WdInfo>>();
/** Memoised per item, so the sheet's link and the category picker share one lookup. */
function wikidataCategories(qid: string, opts: CatOpts): Promise<WdInfo> {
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

/** Values of the current statements: the preferred ones if there are any, never deprecated ones. */
function current(entity: any, prop: string): any[] {
  const claims: any[] = (entity?.claims?.[prop] ?? []).filter((c: any) => c.rank !== 'deprecated');
  const preferred = claims.filter(c => c.rank === 'preferred');
  return (preferred.length ? preferred : claims).map(c => c.mainsnak?.datavalue?.value).filter(Boolean);
}

async function entities(ids: string[], opts: CatOpts): Promise<any[]> {
  if (!ids.length) return [];
  const d = await api(WIKIDATA, { action: 'wbgetentities', ids: ids.join('|'), props: 'claims' }, opts);
  return ids.map(id => d.entities?.[id]).filter(Boolean);
}

const commonsCats = (es: any[]) => [...new Set(es.flatMap(e => current(e, 'P373').map(String)))];
const idsOf = (es: any[], prop: string) => [...new Set<string>(es.flatMap(e => current(e, prop).map(v => v.id)).filter(Boolean))].slice(0, 3);

async function fetchWikidataCategories(qid: string, opts: CatOpts): Promise<WdInfo> {
  const d = await api(WIKIDATA, { action: 'wbgetentities', ids: qid, props: 'claims|sitelinks', sitefilter: 'commonswiki' }, opts);
  const e = d.entities?.[qid] ?? {};
  const item = current(e, 'P373').map(String);
  const site = e.sitelinks?.commonswiki?.title as string | undefined;
  if (site?.startsWith('Category:')) item.push(bare(site));
  const placeIds = idsOf([e], 'P131');
  const place = commonsCats(await entities(placeIds, opts));
  return { item: [...new Set<string>(item)], place, typeIds: idsOf([e], 'P31'), placeIds };
}

/** How far up the P131 chain the patterns look, e.g. town, province, region. */
const PLACE_LEVELS = 3;

/** Place categories from the most specific level upwards. `first` is already known from the item lookup. */
async function placeChain(wd: WdInfo, opts: CatOpts): Promise<string[][]> {
  const levels = [wd.place];
  let es = await entities(wd.placeIds, opts);
  while (levels.length < PLACE_LEVELS) {
    es = await entities(idsOf(es, 'P131'), opts);
    if (!es.length) break;
    levels.push(commonsCats(es));
  }
  return levels;
}

/** How a place can read inside a category name. Commons writes "the province of Burgos", Wikidata "Province of Burgos". */
function placeForms(place: string): string[] {
  const forms = [place, `the ${place}`];
  if (/^(Province|Region|Community|District|Department|County) of /.test(place)) forms.push(`the ${place[0].toLowerCase()}${place.slice(1)}`);
  return forms;
}

/**
 * Categories built from patterns, such as "Churches in Burgos" (only for items without an own category, otherwise
 * that belongs on the item's category, not on each photo) and "2026 in Burgos". A pattern is used only if the
 * category exists; if the town has none, the next level up is tried.
 */
async function patternCategories(wd: WdInfo, year: number | undefined, opts: CatOpts): Promise<{ info: CatInfo; source: Source; level: number }[]> {
  const types = wd.item.length ? [] : commonsCats(await entities(wd.typeIds, opts));
  if (!types.length && !year) return [];
  const levels = await placeChain(wd, opts);

  // One group per wanted suggestion, each with its names ordered from best to worst.
  const inPlaces = (head: string, preps: string[]) =>
    levels.flat().flatMap(p => preps.flatMap(prep => placeForms(p).map(form => `${head} ${prep} ${form}`)));
  const groups: { source: Source; names: string[] }[] = types.map(type => ({ source: 'type', names: inPlaces(type, ['in', 'of']) }));
  if (year) groups.push({ source: 'year', names: inPlaces(String(year), ['in']) });

  const all = groups.flatMap(g => g.names);
  const batches: string[][] = [];
  for (let i = 0; i < all.length; i += 50) batches.push(all.slice(i, i + 50));   // the API's limit per request
  const checked = (await Promise.all(batches.map(b => checkCategories(b, opts)))).flat();
  const found = new Map(checked.filter(i => i.exists && !i.softRedirect).map(i => [i.name, i]));
  return groups.flatMap(g => {
    const name = g.names.find(n => found.has(n));
    if (!name) return [];
    // 0 = the town, 1 = the level above, ...
    const level = levels.findIndex(ps => ps.some(p => placeForms(p).some(form => name.endsWith(` ${form}`))));
    return [{ info: found.get(name)!, source: g.source, level }];
  });
}

/**
 * Suggest categories for a photo of `it`. Ranked: the item's own Commons category, then the patterns (type in place),
 * categories shared by photos already taken at the spot, the place (as a broader hint) and the year.
 * Place and year are never preselected.
 * Only categories that exist on Commons are returned.
 */
export async function suggestCategories(it: Pick<Item, 'qid' | 'lat' | 'lon'>, opts: SuggestOpts = {}): Promise<Suggestion[]> {
  const [wd, near] = await Promise.all([
    wikidataCategories(it.qid, opts).catch((): WdInfo => ({ item: [], place: [], typeIds: [], placeIds: [] })),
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
  const patterns = await patternCategories(wd, opts.year, opts).catch(() => []);
  patterns.forEach(p => add(p.info.name, p.source));
  wd.place.forEach(n => add(n, 'place'));

  const info = new Map(patterns.map(p => [p.info.name, p.info]));
  const unchecked = [...cands.keys()].filter(n => !info.has(n));
  for (const i of await checkCategories(unchecked, opts).catch(() => [])) info.set(i.name, i);
  const valid = [...cands.values()].filter(s => {
    const i = info.get(s.name);
    return !i || (i.exists && !i.softRedirect);   // if the check itself failed, keep the candidate
  });

  // Preselect: the item's own category; else one "type in place" pattern; else the neighbours' top category when at
  // least two photos agree. Neighbours may show something else at the same spot, so a pattern wins over them.
  const best = valid.some(s => s.source === 'item') ? 'item' : valid.some(s => s.source === 'type') ? 'type' : null;
  if (best === 'item') for (const s of valid) s.preselect = s.source === 'item';
  else if (best === 'type') {
    const generic = (name: string) => /^Monuments and memorials /.test(name) ? 1 : 0;
    const [first] = patterns.filter(p => p.source === 'type' && valid.some(s => s.name === p.info.name))
      .sort((a, b) => generic(a.info.name) - generic(b.info.name) || a.level - b.level);
    for (const s of valid) s.preselect = s.name === first?.info.name;
  }
  else {
    const top = valid.find(s => s.source === 'neighbors');
    if (top && (top.count ?? 0) >= 2) top.preselect = true;
  }
  const rank: Record<Source, number> = { item: 0, type: 1, neighbors: 2, place: 3, year: 4 };
  return valid.sort((a, b) => rank[a.source] - rank[b.source] || (b.count ?? 0) - (a.count ?? 0));
}

/** Wikitext lines for the categories of a file page. With no category, the standard maintenance template is used. */
export function categoryWikitext(categories: string[], date: Date = new Date()): string {
  if (categories.length) return categories.map(c => `[[Category:${bare(c)}]]`).join('\n');
  const month = date.toLocaleString('en', { month: 'long' });
  return `{{Uncategorized|year=${date.getFullYear()}|month=${month}|day=${date.getDate()}}}`;
}
