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
export const me = () => fetch('/api/me').then(r => j<{ user: string | null; admin?: boolean; devLogin: boolean; canUpload: boolean; uploadTarget: 'test' | 'prod' }>(r));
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
/** Send one cleaned photo and its details. The custom header is what tells the server this is our own page asking. */
export async function uploadPhoto(file: Blob, meta: object): Promise<UploadResult> {
  const form = new FormData();
  form.set('file', file, 'photo.jpg');
  form.set('meta', JSON.stringify(meta));
  return j<UploadResult>(await fetch('/api/upload', { method: 'POST', headers: { 'X-GapMap-Upload': '1' }, body: form }));
}
