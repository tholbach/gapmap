import { I18nError } from '../core/i18n';
import { api, editToken, failure } from './mediawiki';

type Fetch = typeof fetch;
const norm = (s: string) => s.replace(/_/g, ' ').trim().toLowerCase();

/** The Wikidata property that holds the image. P18 on Wikidata; Test Wikidata has its own numbering (WIKIDATA_IMAGE_PROPERTY). */
export const imageProperty = () => (/^P[1-9]\d{0,9}$/.test(process.env.WIKIDATA_IMAGE_PROPERTY ?? '') ? process.env.WIKIDATA_IMAGE_PROPERTY! : 'P18');

export type ImageResult = 'set' | 'has';

/**
 * Link an uploaded file to a Wikidata item as its image, but ONLY if the item has no image yet (never overwrites what
 * the community chose). The file must exist on Commons and have been uploaded by this very account, so the route cannot
 * be used to attach other people's pictures.
 */
export async function setItemImage(o: { wikidataApi: string; commonsApi: string; bearer: string; account: string; qid: string; filename: string; comment: string }, doFetch: Fetch = fetch): Promise<ImageResult> {
  const prop = imageProperty();
  const f = await api(`${o.commonsApi}?${new URLSearchParams({ action: 'query', titles: `File:${o.filename}`, prop: 'imageinfo', iiprop: 'user', format: 'json', formatversion: '2' })}`, null, {}, doFetch);
  const page = f?.query?.pages?.[0];
  if (!page || page.missing || page.invalid) throw new I18nError('srv.imageNoFile');
  const uploader = String(page.imageinfo?.[0]?.user ?? '');
  if (norm(uploader) !== norm(o.account)) throw new I18nError('srv.imageNotYours');

  const e = await api(`${o.wikidataApi}?${new URLSearchParams({ action: 'wbgetentities', ids: o.qid, props: 'claims', format: 'json', formatversion: '2' })}`, null, {}, doFetch);
  const entity = e?.entities?.[o.qid];
  if (!entity || entity.missing !== undefined) throw new I18nError('srv.noItem', { qid: o.qid });
  if (Array.isArray(entity.claims?.[prop]) && entity.claims[prop].length) return 'has';

  const token = await editToken(o.wikidataApi, o.bearer, doFetch);
  const body = new URLSearchParams({
    action: 'wbcreateclaim', entity: o.qid, property: prop, snaktype: 'value', value: JSON.stringify(o.filename),
    summary: o.comment, token, format: 'json', formatversion: '2', ...(entity.lastrevid ? { baserevid: String(entity.lastrevid) } : {}),
  });
  const d = await api(o.wikidataApi, o.bearer, { method: 'POST', body }, doFetch);
  if (d?.error) throw failure(d.error.code, d.error.info);
  return 'set';
}
