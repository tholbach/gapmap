import { IMAGE_PROPS, type Item } from './types';
import { I18nError, getLang, t } from './i18n';
import { wmFetch } from './http';

const ENDPOINT = 'https://query.wikidata.org/sparql';

export { checkUserQuery, type QueryCheck } from './validate';

/** Options let the server inject its own fetch (User-Agent, concurrency limit, retries). */
export interface LoadOpts { fetch?: typeof fetch; }

async function select(query: string, doFetch: typeof fetch = wmFetch): Promise<any[]> {
  let res: Response;
  try {
    res = await doFetch(`${ENDPOINT}?format=json&query=${encodeURIComponent(query)}`, {
      headers: { Accept: 'application/sparql-results+json' },
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;            // cancelled by us, not a Wikidata problem
    // A timeout on Wikidata's side has no CORS headers, so the browser reports a plain network error.
    throw new I18nError('err.slow');
  }
  if (res.status === 429) throw new I18nError('err.rate');
  if (!res.ok) throw res.status >= 500 ? new I18nError('err.slow') : new I18nError('err.queryFailed', { status: res.status });
  try {
    return (await res.json()).results.bindings;
  } catch {
    // Wikidata cuts the stream mid-response when the query hits its 60 second limit.
    throw new I18nError('err.slow');
  }
}

const qidOf = (uri: string) => uri.split('/').pop() as string;

/**
 * Campaign items. Fast path: one light query for the coordinates, plus one light query per photo statement.
 * No label service and no OPTIONAL joins: those made the combined query time out on WDQS.
 * `sparql` is the campaign's own SELECT, wrapped so Wikidata evaluates it first.
 */
export type Scope = { kind: 'campaign'; sparql: string };

export async function loadItems(scope: Scope, props: string[], opts: LoadOpts = {}): Promise<Item[]> {
  const block = `{ ${scope.sparql} } hint:Prior hint:runFirst true.`;
  const [coords, ...have] = await Promise.all([
    select(`SELECT ?item ?coord WHERE { ${block} ?item wdt:P625 ?coord. }`, opts.fetch),
    ...props.map(p => select(`SELECT ?item ?v WHERE { ${block} ?item wdt:${p} ?v. }`, opts.fetch)),
  ]);
  const items = new Map<string, Item>();
  for (const b of coords) {
    const m = /Point\(([-\d.e]+) ([-\d.e]+)\)/.exec(b.coord?.value ?? '');
    if (!m) continue;
    const qid = qidOf(b.item.value);
    if (!items.has(qid)) items.set(qid, { qid, label: qid, lon: +m[1], lat: +m[2], have: {} });
  }
  props.forEach((p, i) => {
    for (const b of have[i]) {
      const it = items.get(qidOf(b.item.value));
      if (it && !it.have[p]) it.have[p] = decodeURIComponent(qidOf(b.v.value));
    }
  });
  return [...items.values()];
}

export interface Box { west: number; south: number; east: number; north: number; }
export interface AreaResult { items: Item[]; truncated: boolean; }
const AREA_LIMIT = 2000;

const boxService = (b: Box) => `SERVICE wikibase:box {
    ?item wdt:P625 ?coord.
    bd:serviceParam wikibase:cornerSouthWest "Point(${b.west} ${b.south})"^^geo:wktLiteral.
    bd:serviceParam wikibase:cornerNorthEast "Point(${b.east} ${b.north})"^^geo:wktLiteral.
  }`;

/**
 * Explore mode: every Wikidata item with coordinates inside a box, live (nothing is cached).
 * "Missing" and "has photo" are separate queries, each with its own limit, so a crowded area can never
 * mislabel an item. `truncated` tells the UI that some items were cut off and the user should zoom in.
 */
export async function loadArea(box: Box, props: string[], opts: LoadOpts & { signal?: AbortSignal } = {}): Promise<AreaResult> {
  const f: typeof fetch = opts.fetch ?? ((u, i) => wmFetch(u, { ...i, signal: opts.signal }));
  const block = boxService(box);
  const noPhoto = props.map(p => `FILTER NOT EXISTS { ?item wdt:${p} [] }`).join(' ');
  const [missing, ...have] = await Promise.all([
    select(`SELECT ?item ?coord WHERE { ${block} ${noPhoto} } LIMIT ${AREA_LIMIT}`, f),
    ...props.map(p => select(`SELECT ?item ?coord ?v WHERE { ${block} ?item wdt:${p} ?v } LIMIT ${AREA_LIMIT}`, f)),
  ]);
  const items = new Map<string, Item>();
  const add = (b: any) => {
    const m = /Point\(([-\d.e]+) ([-\d.e]+)\)/.exec(b.coord?.value ?? '');
    if (!m) return null;
    const qid = qidOf(b.item.value);
    if (!items.has(qid)) items.set(qid, { qid, label: qid, lon: +m[1], lat: +m[2], have: {} });
    return items.get(qid)!;
  };
  missing.forEach(add);
  props.forEach((p, i) => {
    for (const b of have[i]) {
      const it = add(b);
      if (it && !it.have[p]) it.have[p] = decodeURIComponent(qidOf(b.v.value));
    }
  });
  return { items: [...items.values()], truncated: missing.length >= AREA_LIMIT || have.some(h => h.length >= AREA_LIMIT) };
}

/** Name and short description of an item, loaded lazily (when a pin is tapped) through the fast, CORS-enabled Wikidata API. */
export interface ItemInfo { label: string; description: string; }
const infoCache = new Map<string, ItemInfo>();
export async function fetchInfo(qid: string, lang: string = getLang()): Promise<ItemInfo> {
  const key = `${lang}:${qid}`;
  if (infoCache.has(key)) return infoCache.get(key)!;
  const order = [...new Set([lang, 'es', 'en'])];
  const r = await wmFetch(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${qid}&props=labels|descriptions&languages=${order.join('|')}&format=json&origin=*`);
  const e = (await r.json()).entities?.[qid] ?? {};
  const pick = (o: any) => order.map(l => o?.[l]?.value).find(Boolean) ?? '';
  const info = { label: pick(e.labels) || qid, description: pick(e.descriptions) };
  infoCache.set(key, info);
  return info;
}

/** Name and kind ("church", "bridge") of many items at once, in the reader's language, for lists. */
export interface NameAndType { label: string; type: string; }
const typeCache = new Map<string, NameAndType>();
export async function fetchNamesAndTypes(qids: string[], lang: string = getLang(), opts: LoadOpts = {}): Promise<Map<string, NameAndType>> {
  const wanted = [...new Set(qids)].filter(q => /^Q\d+$/.test(q));
  const missing = wanted.filter(q => !typeCache.has(`${lang}:${q}`));
  const languages = [...new Set([lang, 'es', 'en', 'mul'])].join(',');
  for (let i = 0; i < missing.length; i += 200) {
    const rows = await select(`SELECT ?item ?itemLabel ?typeLabel WHERE { VALUES ?item { ${missing.slice(i, i + 200).map(q => `wd:${q}`).join(' ')} }
      OPTIONAL { ?item wdt:P31 ?type. } SERVICE wikibase:label { bd:serviceParam wikibase:language "${languages}". } }`, opts.fetch);
    const found = new Map<string, { label: string; types: Set<string> }>();
    for (const b of rows) {
      if (!b.item) continue;
      const qid = qidOf(b.item.value);
      const e = found.get(qid) ?? found.set(qid, { label: '', types: new Set() }).get(qid)!;
      // The label service answers with the Q-id when there is no name: that is not worth showing.
      const name = (v?: string) => (v && !/^Q\d+$/.test(v) ? v : '');
      e.label ||= name(b.itemLabel?.value);
      if (name(b.typeLabel?.value)) e.types.add(b.typeLabel.value);
    }
    for (const [qid, e] of found) typeCache.set(`${lang}:${qid}`, { label: e.label, type: [...e.types].slice(0, 2).join(', ') });
  }
  return new Map(wanted.flatMap(q => { const hit = typeCache.get(`${lang}:${q}`); return hit ? [[q, hit] as const] : []; }));
}

/** Batch label lookup (server side): up to 50 ids per Wikidata API call. */
export async function fetchLabels(qids: string[], opts: LoadOpts = {}, langs = ['es', 'en', 'de', 'fr']): Promise<Record<string, string>> {
  const doFetch = opts.fetch ?? wmFetch;
  const out: Record<string, string> = {};
  for (let i = 0; i < qids.length; i += 50) {
    const ids = qids.slice(i, i + 50).join('|');
    const r = await doFetch(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${ids}&props=labels&languages=${langs.join('|')}&format=json`);
    if (!r.ok) continue;
    const ents = (await r.json()).entities ?? {};
    for (const [q, e] of Object.entries<any>(ents)) {
      const l = langs.map(x => e.labels?.[x]?.value).find(Boolean);
      if (l) out[q] = l;
    }
  }
  return out;
}

export const propLabel = (id: string) => (IMAGE_PROPS.some(p => p.id === id) ? t(`prop.${id}` as any) : id);
