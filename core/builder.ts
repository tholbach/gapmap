/**
 * Guided campaign builder: turn "what" (kinds of things) and "where" (an area) into a simple, fast SPARQL query.
 * The generated query only uses a direct `wdt:P31` class match and ONE `wdt:P131*` path, which is the shape
 * Wikidata answers reliably. Everything here reads public data, no login needed.
 */

import { getLang, t, type Key } from './i18n';
import { wmFetch } from './http';

export interface Entity { id: string; label: string; description: string; }

/** Common kinds of things (Wikidata classes). Matched directly on instance-of, without subclasses, to keep queries fast. */
const PRESET_IDS = ['Q39614', 'Q16970', 'Q23413', 'Q4989906', 'Q33506', 'Q3914', 'Q12280', 'Q483453', 'Q39715', 'Q38720', 'Q55488', 'Q35509'];
/** The presets with names in the current language. */
export const presets = (): Entity[] => PRESET_IDS.map(id => ({ id, label: t(`kind.${id}` as Key), description: '' }));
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

/** A short URL name suggestion, for example "cemetery-castilla-y-leon". */
export function suggestSlug(b: BuildInput): string {
  if (!b.classes.length || !b.area) return '';
  const clean = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return [b.classes.length === 1 ? b.classes[0].label : 'places', b.area.label].map(clean).filter(Boolean).join('-').slice(0, 40).replace(/-+$/, '');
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
