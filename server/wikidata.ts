import { I18nError } from '../core/i18n';
import { api, editToken, failure, reasons, withTag } from './mediawiki';

type Fetch = typeof fetch;
const norm = (s: string) => s.replace(/_/g, ' ').trim().toLowerCase();

/** The Wikidata property that holds the image. P18 on Wikidata; Test Wikidata has its own numbering (WIKIDATA_IMAGE_PROPERTY). */
export const imageProperty = () => (/^P[1-9]\d{0,9}$/.test(process.env.WIKIDATA_IMAGE_PROPERTY ?? '') ? process.env.WIKIDATA_IMAGE_PROPERTY! : 'P18');

export type ImageResult = 'set' | 'has';

/** How far (metres) from the item a photo may have been taken before we refuse to link it. */
export const LINK_MAX_M = 150;
function metres(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 12742000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Link an uploaded file to a Wikidata item as its image, but ONLY if the item has no image yet (never overwrites what
 * the community chose). The file must exist on Commons and have been uploaded by this very account, so the route cannot
 * be used to attach other people's pictures.
 *
 * With `existing` the file may be somebody else's (a photo already on Commons near the item). Because that is easier to
 * get wrong, it must then be a real image whose own coordinates are within LINK_MAX_M of the item's coordinates.
 */
export async function setItemImage(o: { wikidataApi: string; commonsApi: string; bearer: string; account: string; qid: string; filename: string; comment: string; existing?: boolean }, doFetch: Fetch = fetch): Promise<ImageResult> {
  const prop = imageProperty();
  const f = await api(`${o.commonsApi}?${new URLSearchParams({ action: 'query', titles: `File:${o.filename}`, prop: 'imageinfo|coordinates', iiprop: 'user|mime', format: 'json', formatversion: '2' })}`, null, {}, doFetch);
  const page = f?.query?.pages?.[0];
  if (!page || page.missing || page.invalid) throw new I18nError('srv.imageNoFile');
  const uploader = String(page.imageinfo?.[0]?.user ?? '');
  if (o.existing) {
    if (!String(page.imageinfo?.[0]?.mime ?? '').startsWith('image/')) throw new I18nError('srv.imageNoFile');
  } else if (norm(uploader) !== norm(o.account)) throw new I18nError('srv.imageNotYours');

  const e = await api(`${o.wikidataApi}?${new URLSearchParams({ action: 'wbgetentities', ids: o.qid, props: 'claims', format: 'json', formatversion: '2' })}`, null, {}, doFetch);
  const entity = e?.entities?.[o.qid];
  if (!entity || entity.missing !== undefined) throw new I18nError('srv.noItem', { qid: o.qid });
  if (Array.isArray(entity.claims?.[prop]) && entity.claims[prop].length) return 'has';
  if (o.existing) {
    const at = page.coordinates?.[0];
    const v = entity.claims?.P625?.[0]?.mainsnak?.datavalue?.value;
    if (!at || !v || typeof v.latitude !== 'number' || typeof v.longitude !== 'number') throw new I18nError('srv.imageNotNear');
    if (metres({ lat: at.lat, lon: at.lon }, { lat: v.latitude, lon: v.longitude }) > LINK_MAX_M) throw new I18nError('srv.imageNotNear');
  }

  const token = await editToken(o.wikidataApi, o.bearer, doFetch);
  const body = (tags: string | null) => new URLSearchParams({
    ...(tags ? { tags } : {}),
    action: 'wbcreateclaim', entity: o.qid, property: prop, snaktype: 'value', value: JSON.stringify(o.filename),
    summary: o.comment, token, format: 'json', formatversion: '2', ...(entity.lastrevid ? { baserevid: String(entity.lastrevid) } : {}),
  });
  const d = await withTag(tags => api(o.wikidataApi, o.bearer, { method: 'POST', body: body(tags) }, doFetch));
  if (d?.error) {
    const e = failure(d.error.code, [d.error.info, reasons(d.error)].filter(Boolean).join(' - '));
    // this is an edit of the Wikidata item, not an upload to Commons: say so
    throw e.key === 'srv.uploadFailed' ? new I18nError('srv.linkFailed', e.vars) : e;
  }
  return 'set';
}
