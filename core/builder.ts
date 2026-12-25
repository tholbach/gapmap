/**
 * Guided campaign builder: turn "what" (kinds of things) and "where" (an area) into a simple, fast SPARQL query.
 * The generated query only uses a direct `wdt:P31` class match and ONE `wdt:P131*` path, which is the shape
 * Wikidata answers reliably. Everything here reads public data, no login needed.
 */

import { getLang, t, type Key } from './i18n';
import { wmFetch } from './http';

/** `en` is the English name, used for the web address whatever language the person reads GapMap in. */
export interface Entity { id: string; label: string; description: string; en?: string; }

/** Common kinds of things (Wikidata classes). Matched directly on instance-of, without subclasses, to keep queries fast. */
const PRESET_IDS = ['Q39614', 'Q16970', 'Q23413', 'Q4989906', 'Q33506', 'Q3914', 'Q12280', 'Q483453', 'Q39715', 'Q38720', 'Q55488', 'Q35509'];
/** English names of the presets (for web addresses, which are always English). */
const PRESET_EN: Record<string, string> = {
  Q39614: 'cemetery', Q16970: 'church building', Q23413: 'castle', Q4989906: 'monument', Q33506: 'museum', Q3914: 'school',
  Q12280: 'bridge', Q483453: 'fountain', Q39715: 'lighthouse', Q38720: 'windmill', Q55488: 'railway station', Q35509: 'cave',
};
/** The presets with names in the current language. */
export const presets = (): Entity[] => PRESET_IDS.map(id => ({ id, label: t(`kind.${id}` as Key), description: '', en: PRESET_EN[id] }));
export const isPreset = (id: string) => PRESET_IDS.includes(id);

const QID = /^Q\d+$/;

export interface BuildInput { classes: Entity[]; area: Entity | null; limit?: number; }

/** The SPARQL for a guided campaign. Returns '' while the input is incomplete. */
export function buildQuery(b: BuildInput): string {
  const classes = b.classes.filter(c => QID.test(c.id));
  if (!classes.length || !b.area || !QID.test(b.area.id)) return '';
  const limit = Math.min(Math.max(Math.round(b.limit ?? 3000), 1), 10000);
  const name = (e: Entity) => (e.label || e.id).replace(/[\r\n]/g, ' ');
  const kind = classes.length === 1
    ? `  ?item wdt:P31 wd:${classes[0].id}.     # instance of: ${name(classes[0])}`
    : `  VALUES ?kind { ${classes.map(c => `wd:${c.id}`).join(' ')} }   # ${classes.map(name).join(', ')}\n  ?item wdt:P31 ?kind.`;
  return `SELECT ?item WHERE {\n${kind}\n  ?item wdt:P131* wd:${b.area.id}.    # located in: ${name(b.area)}\n} LIMIT ${limit}`;
}

/** Plain-language description of what the query does, for the explanation box. */
export function explainQuery(b: BuildInput): string {
  if (!b.classes.length || !b.area) return '';
  const kinds = b.classes.map(c => c.label || c.id).join(', ');
  return t('builder.explain', { kinds, area: b.area.label || b.area.id });
}

/** English plural of the last word ("cemetery" gives "cemeteries", "church building" gives "church buildings"). */
export function plural(name: string): string {
  const words = name.trim().split(/\s+/);
  let w = words.pop() ?? '';
  if (/[^aeiou]y$/i.test(w)) w = w.slice(0, -1) + 'ies';
  else if (/(s|x|z|ch|sh)$/i.test(w)) w += 'es';
  else if (w) w += 's';
  return [...words, w].join(' ');
}

/**
 * A short web address name, always from the English names, whatever language GapMap is shown in. How it reads depends on the
 * opening word: /of/cemeteries-in-castilla-y-leon (the default, also used for /c/), /in/castilla-y-leon-of-cemeteries.
 */
export function suggestSlug(b: BuildInput, prefix: 'c' | 'of' | 'in' = 'of'): string {
  if (!b.classes.length || !b.area) return '';
  const clean = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const where = clean(b.area.en || b.area.label);
  const build = (what: string) => (prefix === 'in' ? [where, 'of', what] : [what, 'in', where]).filter(Boolean).join('-');   // "cemeteries in castilla"; the in-address reads the other way round
  // one kind: its name; two or three: all of them ("airports-and-cemeteries"); more, or too long for an address: "places"
  const names = b.classes.map(c => clean(plural(c.en || c.label))).filter(Boolean);
  const listed = names.length < 2 ? names[0] ?? 'places' : [...names.slice(0, -1), 'and', names[names.length - 1]].join('-');
  const full = build(names.length <= 3 ? listed : 'places');
  return (full.length <= 40 || names.length < 2 ? full : build('places')).slice(0, 40).replace(/-+$/, '');
}

/** The English name of a Wikidata item (for the web address), or null if it has none or Wikidata cannot be reached. */
export async function englishName(id: string, opts: { fetch?: typeof fetch } = {}): Promise<string | null> {
  if (!QID.test(id)) return null;
  try {
    const p = new URLSearchParams({ action: 'wbgetentities', ids: id, props: 'labels', languages: 'en', format: 'json', origin: '*' });
    const r = await (opts.fetch ?? wmFetch)(`https://www.wikidata.org/w/api.php?${p}`);
    if (!r.ok) return null;
    return (await r.json())?.entities?.[id]?.labels?.en?.value ?? null;
  } catch { return null; }
}

/** Search Wikidata for places or kinds of things by name (what the user types). */
export async function searchEntities(term: string, lang: string = getLang(), opts: { fetch?: typeof fetch } = {}): Promise<Entity[]> {
  const q = term.trim();
  if (q.length < 2) return [];
  const p = new URLSearchParams({
    action: 'wbsearchentities', search: q, language: lang, uselang: lang, type: 'item', limit: '8', format: 'json', origin: '*',
  });
  const r = await (opts.fetch ?? wmFetch)(`https://www.wikidata.org/w/api.php?${p}`);
  if (!r.ok) throw new Error(t('builder.searchFail', { status: r.status }));
  const d = await r.json();
  return (d.search ?? []).map((x: any) => ({ id: x.id, label: x.label ?? x.id, description: x.description ?? '' }));
}

/** Suggested campaign title, in the current language. */
export function suggestTitle(b: BuildInput): string {
  if (!b.classes.length || !b.area) return '';
  return b.classes.length === 1
    ? t('builder.titleKind', { kind: b.classes[0].label, area: b.area.label })
    : t('builder.titlePlaces', { area: b.area.label });
}
