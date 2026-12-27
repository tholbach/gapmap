import type { Campaign, Item } from '../core/types';
import { getLang } from '../core/i18n';

/** Every request tells the server which language to answer in. */
const fetch = (url: string, init: RequestInit = {}) =>
  globalThis.fetch(url, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), 'X-Lang': getLang() } });

/** An error answer from the server. The extra fields tell the app what it can do about it (try again, save anyway). */
export class ApiError extends Error {
  constructor(message: string, public status: number, public body: { retryable?: boolean; busy?: boolean; retryAfter?: number } = {}) { super(message); }
}
async function j<T>(r: Response): Promise<T> {
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError((body as any).error ?? `HTTP ${r.status}`, r.status, body as any);
  return body as T;
}
/** The kind of page the app was opened on, for the server's daily visit totals (no address, no slug). */
const pageKind = (path: string) => /^\/(new|.+\/edit)\/?$/.test(path) ? 'editor' : /^\/(about|campaigns|maps|admin)\/?$/.exec(path)?.[1]
  ?? (path.startsWith('/m/') ? 'private' : /^\/(c|of|in)\//.test(path) ? 'campaign' : 'map');
/** The website the visitor came from (its name only, never the address), or nothing for a visit from the same site or without one. */
const cameFrom = () => { try { const h = new URL(document.referrer).hostname; return h && h !== location.hostname ? h : ''; } catch { return ''; } };
export const me = () => fetch('/api/me', { headers: { 'X-Page': pageKind(location.pathname), ...(cameFrom() ? { 'X-Ref': cameFrom() } : {}) } }).then(r => j<{ user: string | null; admin?: boolean; devLogin: boolean; canUpload: boolean; uploadTarget: 'test' | 'prod' }>(r));
export const logout = () => fetch('/api/auth/logout', { method: 'POST' }).then(r => j(r));
export const listCampaigns = () => fetch('/api/campaigns').then(r => j<Pick<Campaign, 'slug' | 'prefix' | 'title' | 'owner' | 'description' | 'cover'>[]>(r));
export const listMyCampaigns = () => fetch('/api/my-campaigns').then(r => j<MapRef[]>(r));
export const getCampaign = (s: string) => fetch(`/api/campaigns/${encodeURIComponent(s)}`).then(r => j<Campaign>(r));
/** The campaign title if this web address is already used, else null. */
export const slugTaken = (s: string) => fetch(`/api/campaigns/${encodeURIComponent(s)}`)
  .then(async r => (r.ok ? ((await r.json()) as Campaign).title || s : null));
/** `unverified`: save although Wikidata could not check the query in time (the server only allows it right after such a failure). */
export const saveCampaign = (c: Campaign, isNew = false, unverified = false) =>
  fetch(`/api/campaigns/${encodeURIComponent(c.slug)}${isNew ? '?create=1' : ''}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(unverified ? { ...c, unverified: true } : c),
  }).then(r => j<{ result: string; items: number | null }>(r));
export const deleteCampaign = (s: string) => fetch(`/api/campaigns/${encodeURIComponent(s)}`, { method: 'DELETE' }).then(r => j(r));
export interface CampaignItems { items: Item[]; updated: number; stale: boolean; error: string | null; }
export const getItems = (s: string) => fetch(`/api/campaigns/${encodeURIComponent(s)}/items`).then(r => j<CampaignItems>(r));
export const refreshItems = (s: string) => fetch(`/api/campaigns/${encodeURIComponent(s)}/refresh`, { method: 'POST' }).then(r => j<CampaignItems>(r));
export const testQuery = (sparql: string, props: string[], signal?: AbortSignal) =>
  fetch('/api/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sparql, props }), signal })
    .then(r => j<{ items: number; missing: number; warnings: string[] }>(r));

export const getConfig = () => fetch('/api/config').then(r => j<{ contact: string | null; source: string | null }>(r));

// ---- private maps
export type MapRef = { slug: string; title: string; prefix?: 'c' | 'of' | 'in'; visibility?: 'unlisted' };
const json = (method: string, body: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
export const listMyMaps = () => fetch('/api/my-maps').then(r => j<MapRef[]>(r));
export const createMap = (title: string, start: Campaign['start']) => fetch('/api/maps', json('POST', { title, start })).then(r => j<MapRef>(r));
export const renameMap = (slug: string, title: string) => fetch(`/api/maps/${encodeURIComponent(slug)}`, json('PATCH', { title })).then(r => j(r));
export const addMapItem = (slug: string, qid: string) => fetch(`/api/maps/${encodeURIComponent(slug)}/items`, json('POST', { qid })).then(r => j<{ items: string[] }>(r));
export const removeMapItem = (slug: string, qid: string) => fetch(`/api/maps/${encodeURIComponent(slug)}/items/${encodeURIComponent(qid)}`, { method: 'DELETE' }).then(r => j<{ items: string[] }>(r));

// ---- photo upload
/** Step two: set the uploaded file as the Wikidata item's image (the server only does it when the item has none). */
export async function setItemImage(qid: string, filename: string): Promise<{ status: 'set' | 'has' }> {
  return j<{ status: 'set' | 'has' }>(await fetch('/api/item-image', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ qid, filename }) }));
}
/** Link a photo that is already on Commons (taken by anybody, near the item) as the item's image. The server checks the distance. */
export async function linkExistingImage(qid: string, filename: string): Promise<{ status: 'set' | 'has' }> {
  return j<{ status: 'set' | 'has' }>(await fetch('/api/item-image', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ qid, filename, existing: true }) }));
}
export interface UploadResult { filename: string; url: string }
/**
 * Where an upload stands. Only the way from this device to our server can be measured (`sent` is 0 to 1). What the
 * server then does with Commons and Wikidata reports nothing in between.
 */
export type UploadProgress = { step: 'send'; sent: number } | { step: 'commons' } | { step: 'wikidata' };
/**
 * Send one cleaned photo and its details. The custom header is what tells the server this is our own page asking.
 * XMLHttpRequest rather than fetch, because only it can tell how much has been sent.
 */
export function uploadPhoto(file: Blob, meta: object, onProgress?: (p: UploadProgress) => void): Promise<UploadResult> {
  const form = new FormData();
  form.set('file', file, 'photo.jpg');
  form.set('meta', JSON.stringify(meta));
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/api/upload');
    x.setRequestHeader('X-GapMap-Upload', '1');
    x.upload.onprogress = e => { if (e.lengthComputable) onProgress?.({ step: 'send', sent: e.loaded / e.total }); };
    x.upload.onload = () => onProgress?.({ step: 'commons' });
    x.onload = () => resolve(j<UploadResult>(new Response(x.responseText, { status: x.status })));
    x.onerror = x.onabort = () => reject(new TypeError('Failed to fetch'));       // the same error fetch gives without a connection
    onProgress?.({ step: 'send', sent: 0 });
    x.send(form);
  });
}
