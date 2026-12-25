import { categoryWikitext } from './categories';
import { isDescriptionLang, MAX_DESCRIPTIONS, type Description } from './languages';
import type { Key } from './i18n';

/** Free licences a photographer can choose, and the template each one puts on the file page. */
export const LICENCES: { id: string; label: Key; template: string }[] = [
  { id: 'cc-by-sa-4.0', label: 'lic.ccbysa', template: '{{self|cc-by-sa-4.0}}' },
  { id: 'cc-by-4.0', label: 'lic.ccby', template: '{{self|cc-by-4.0}}' },
  { id: 'cc-zero', label: 'lic.cc0', template: '{{self|cc-zero}}' },
];

/** Every upload made through GapMap goes into this (hidden) category, so the community can review what the tool produces. */
export const TRACKING_CATEGORY = 'Uploaded with GapMap';
const sameCategory = (a: string, b: string) => a.replace(/^category:/i, '').replace(/_/g, ' ').trim().toLowerCase() === b.toLowerCase();

/** A Commons file name without the characters MediaWiki forbids (no extension). */
export const fileName = (s: string) => s.replace(/[#<>\[\]|{}:/\\?*"]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);

/** The largest photo we accept. Commons takes far more, but a phone and our server should not have to hold more. */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/** Everything the photographer decided, as the server receives it. The author is never part of it: it is the logged-in account. */
export interface UploadMeta {
  qid: string;
  /** File name on Commons, ending in .jpg. */
  title: string;
  /** One description per language (at least one), in the order the photographer gave them. */
  descriptions: Description[];
  licence: string;
  categories: string[];
  uncategorized: boolean;
  takenAt: string | null;
  /** The camera position, only when the photographer chose to put it into the file. */
  location: { lat: number; lon: number } | null;
}

/**
 * Text that can be put into a file page without any wiki markup coming along: links, templates, tags and tables
 * are turned into plain characters, so a description can never inject something into Commons.
 */
export function plainForWikitext(s: string, max = 500): string {
  return s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
    .replace(/[\[\]{}|<>=#*:;~&]/g, c => `&#${c.charCodeAt(0)};`);
}

export type MetaCheck = { ok: true; meta: UploadMeta } | { ok: false; key: Key };

/** Check the details of an upload. Returns clean values, or the reason (a message key) for refusing. */
export function validateMeta(raw: unknown): MetaCheck {
  const bad: MetaCheck = { ok: false, key: 'srv.badUpload' };
  if (!raw || typeof raw !== 'object') return bad;
  const r = raw as Record<string, unknown>;
  const qid = String(r.qid ?? '');
  if (!/^Q[1-9]\d{0,12}$/.test(qid)) return { ok: false, key: 'srv.badQid' };

  const base = fileName(String(r.title ?? '').replace(/\.jpe?g$/i, ''));
  if (base.length < 5) return { ok: false, key: 'srv.badTitle' };
  const title = `${base}.jpg`;

  const rawDescs = Array.isArray(r.descriptions) ? r.descriptions : [];
  if (!rawDescs.length || rawDescs.length > MAX_DESCRIPTIONS) return bad;
  const descriptions: Description[] = [];
  for (const d of rawDescs as Array<{ lang?: unknown; text?: unknown }>) {
    const lang = d?.lang, text = typeof d?.text === 'string' ? plainForWikitext(d.text) : '';
    if (!isDescriptionLang(lang) || !text || descriptions.some(x => x.lang === lang)) return bad;      // a known language, some text (as text), each language once
    descriptions.push({ lang, text });
  }
  if (!LICENCES.some(l => l.id === r.licence)) return bad;

  const rawCats = Array.isArray(r.categories) ? r.categories : [];
  const categories = [...new Set(rawCats.map(c => String(c).replace(/^\s*Category:/i, '').replace(/_/g, ' ').trim()).filter(Boolean))];
  if (categories.length > 12 || categories.some(c => c.length > 200 || /[\[\]{}|<>#\u0000-\u001f]/.test(c))) return { ok: false, key: 'srv.cats' };
  const uncategorized = r.uncategorized === true;
  if (!categories.length && !uncategorized) return bad;                 // no category and no explicit "I don't know"

  const takenAt = r.takenAt == null || r.takenAt === '' ? null : String(r.takenAt);
  if (takenAt !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(takenAt) || Number.isNaN(Date.parse(takenAt)))) return bad;

  let location: UploadMeta['location'] = null;
  if (r.location != null) {
    const l = r.location as { lat?: unknown; lon?: unknown };
    if (typeof l.lat !== 'number' || typeof l.lon !== 'number' || !(Math.abs(l.lat) <= 90) || !(Math.abs(l.lon) <= 180)) return bad;
    location = { lat: +l.lat.toFixed(6), lon: +l.lon.toFixed(6) };
  }
  return { ok: true, meta: { qid, title, descriptions, licence: String(r.licence), categories, uncategorized, takenAt, location } };
}

/**
 * The text of the Commons file page: the standard Information template, the photographer as author (the account that is
 * uploading, never a name from the form), the licence, the position when the photographer opted in, and the categories.
 */
export function buildFilePage(meta: UploadMeta, account: string, now: Date = new Date()): string {
  const name = plainForWikitext(account, 100);
  const date = meta.takenAt ?? now.toISOString().slice(0, 10);
  const licence = LICENCES.find(l => l.id === meta.licence)!.template;
  return [
    '=={{int:filedesc}}==',
    '{{Information',
    `|description=${meta.descriptions.map(d => `{{${d.lang}|1=${d.text}}}`).join('\n')}`,
    `|date=${date}`,
    '|source={{own}}',
    `|author=[[User:${name}|${name}]]`,
    '}}',
    ...(meta.location ? [`{{Location|${meta.location.lat}|${meta.location.lon}}}`] : []),
    '',
    '=={{int:license-header}}==',
    licence,
    '',
    categoryWikitext(meta.categories.filter(c => !sameCategory(c, TRACKING_CATEGORY)), now),
    `[[Category:${TRACKING_CATEGORY}]]`,
  ].join('\n');
}
