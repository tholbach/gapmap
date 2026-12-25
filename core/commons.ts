import { I18nError } from './i18n';
import { wmFetch } from './http';
/** Who made a Commons file and under which licence, as Commons itself states it. Needed whenever we show the image. */
export interface Credit { author: string; authorUrl: string | null; license: string; licenseUrl: string | null; page: string; }
export interface CommonsFile { title: string; thumb: string; page: string; distance: number; categories: string[]; credit: Credit; }

const COMMONS_ROOT = 'https://commons.wikimedia.org';
const META_FIELDS = 'Artist|Credit|LicenseShortName|LicenseUrl|UsageTerms';

/** Plain text of an HTML snippet from Commons metadata (the author field often contains links and markup). */
function htmlToText(html: string): string {
  const text = typeof DOMParser !== 'undefined'
    ? (new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '')
    : html.replace(/<[^>]*>/g, '');
  return text.replace(/\s+/g, ' ').trim();
}

/** The first link in the author field, if it is a normal web address. */
function firstHttpLink(html: string): string | null {
  const m = /href\s*=\s*["']([^"']+)["']/i.exec(html);
  if (!m) return null;
  let url = m[1].replace(/&amp;/g, '&');
  if (url.startsWith('//')) url = 'https:' + url;
  else if (url.startsWith('/')) url = COMMONS_ROOT + url;
  return /^https?:\/\//i.test(url) ? url : null;
}

/** Build a credit from one `imageinfo` entry that was requested with iiprop=url|extmetadata. */
export function creditFrom(info: any, fallbackPage: string): Credit {
  const meta = info?.extmetadata ?? {};
  const artist: string = meta.Artist?.value ?? '';
  const author = htmlToText(artist) || htmlToText(meta.Credit?.value ?? '');
  const license = htmlToText(meta.LicenseShortName?.value ?? '') || htmlToText(meta.UsageTerms?.value ?? '');
  const licenseUrl: string | null = /^https?:\/\//i.test(meta.LicenseUrl?.value ?? '') ? meta.LicenseUrl.value : null;
  return { author, authorUrl: firstHttpLink(artist), license, licenseUrl, page: info?.descriptionurl ?? fallbackPage };
}

const creditCache = new Map<string, Promise<Credit>>();
/** Credits for files we show by name (for example the photo already on a Wikidata item). */
export function fileCredit(fileName: string, doFetch: typeof fetch = wmFetch): Promise<Credit> {
  let p = creditCache.get(fileName);
  if (!p) {
    const page = `${COMMONS_ROOT}/wiki/File:${encodeURIComponent(fileName.replace(/ /g, '_'))}`;
    p = (async () => {
      const q = new URLSearchParams({ action: 'query', format: 'json', origin: '*', titles: `File:${fileName}`, prop: 'imageinfo', iiprop: 'url|extmetadata', iiextmetadatafilter: META_FIELDS });
      const r = await doFetch(`${COMMONS_ROOT}/w/api.php?${q}`);
      if (!r.ok) throw new I18nError('err.http', { host: 'commons.wikimedia.org', status: r.status });
      const pages = Object.values<any>((await r.json()).query?.pages ?? {});
      return creditFrom(pages[0]?.imageinfo?.[0], page);
    })();
    creditCache.set(fileName, p);
    p.catch(() => creditCache.delete(fileName));
  }
  return p;
}

/** Haversine distance in metres. */
export function distanceM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6371000, rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Files on Commons geotagged within `radius` metres (max 10000) of a point, nearest first. Read-only, no login. */
const nearbyCache = new Map<string, Promise<CommonsFile[]>>();
export function nearbyFiles(lat: number, lon: number, radius = 100, limit = 12, doFetch: typeof fetch = wmFetch): Promise<CommonsFile[]> {
  const key = `${lat.toFixed(5)},${lon.toFixed(5)},${radius},${limit}`;
  let p = nearbyCache.get(key);
  if (!p) {
    p = fetchNearby(lat, lon, radius, limit, doFetch);
    nearbyCache.set(key, p);
    p.catch(() => nearbyCache.delete(key));     // do not cache failures
  }
  return p;
}

async function fetchNearby(lat: number, lon: number, radius: number, limit: number, doFetch: typeof fetch): Promise<CommonsFile[]> {
  const q = new URLSearchParams({
    action: 'query', format: 'json', origin: '*', generator: 'geosearch',
    ggscoord: `${lat}|${lon}`, ggsradius: String(radius), ggslimit: String(limit), ggsnamespace: '6',
    prop: 'imageinfo|coordinates|categories', iiprop: 'url|extmetadata', iiextmetadatafilter: META_FIELDS, iiurlwidth: '240', colimit: '50',
    clshow: '!hidden', cllimit: 'max',
  });
  const r = await doFetch(`https://commons.wikimedia.org/w/api.php?${q}`);
  if (!r.ok) throw new I18nError('err.http', { host: 'commons.wikimedia.org', status: r.status });
  const pages = Object.values<any>((await r.json()).query?.pages ?? {});
  return pages.map(p => {
    const c = p.coordinates?.[0];
    return {
      title: String(p.title).replace(/^File:/, ''),
      thumb: p.imageinfo?.[0]?.thumburl ?? p.imageinfo?.[0]?.url ?? '',
      page: p.imageinfo?.[0]?.descriptionurl ?? `https://commons.wikimedia.org/wiki/${encodeURIComponent(p.title)}`,
      distance: c ? Math.round(distanceM({ lat, lon }, { lat: c.lat, lon: c.lon })) : radius,
      categories: (p.categories ?? []).map((x: any) => String(x.title).replace(/^Category:/, '')),
      credit: creditFrom(p.imageinfo?.[0], `${COMMONS_ROOT}/wiki/${encodeURIComponent(p.title)}`),
    };
  }).filter(f => f.thumb).sort((a, b) => a.distance - b.distance);
}

// ---------------------------------------------------------------- campaign cover photos

/** The URL of a picture (resized by Commons). The file name may contain spaces. */
export const commonsThumb = (name: string, width = 640) => `${COMMONS_ROOT}/wiki/Special:FilePath/${encodeURIComponent(name.replace(/ /g, '_'))}?width=${width}`;
/** The Commons page of a file, where its full attribution lives. */
export const commonsFilePage = (name: string) => `${COMMONS_ROOT}/wiki/File:${encodeURIComponent(name.replace(/ /g, '_'))}`;

const COMMONS_HOSTS = new Set(['commons.wikimedia.org', 'commons.m.wikimedia.org', 'upload.wikimedia.org', 'thumb.wikimedia.org']);

/**
 * A Commons file name from whatever a person pasted: a bare name, "File:Name.jpg", a link to the file page, a
 * Special:FilePath link, or a link to the image itself on upload.wikimedia.org or thumb.wikimedia.org. Returns null when it is none of these.
 */
export function parseCommonsFile(input: string): string | null {
  let s = input.trim();
  if (!s || s.length > 600) return null;
  if (/^https?:\/\//i.test(s)) {
    let u: URL;
    try { u = new URL(s); } catch { return null; }
    if (!COMMONS_HOSTS.has(u.hostname)) return null;
    const parts = u.pathname.split('/').filter(Boolean).map(x => { try { return decodeURIComponent(x); } catch { return x; } });
    if (u.hostname === 'upload.wikimedia.org' || u.hostname === 'thumb.wikimedia.org') {
      // /wikipedia/commons/a/ab/Name.jpg   or   /wikipedia/commons/thumb/a/ab/Name.jpg/320px-Name.jpg
      const i = parts.indexOf('commons');
      if (i < 0) return null;
      const rest = parts.slice(i + 1);
      s = rest[0] === 'thumb' ? rest[3] ?? '' : rest[2] ?? '';
    } else if (parts[0] === 'wiki' && parts[1]?.startsWith('Special:FilePath')) {
      s = parts[2] ?? decodeURIComponent(parts[1].split('/')[1] ?? '');
    } else if (parts[0] === 'wiki') {
      s = parts.slice(1).join('/');
    } else if (u.searchParams.get('title')) {
      s = u.searchParams.get('title')!;
    } else return null;
  }
  if (/[\u0000-\u001f\u007f]/.test(s)) return null;                  // no line breaks or control characters, not even inside
  s = s.replace(/^(File|Image):/i, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s || s.length > 240) return null;
  if (/[\[\]{}|<>#\\/\u0000-\u001f]/.test(s)) return null;         // characters MediaWiki forbids in titles
  if (!/\.[A-Za-z0-9]{2,5}$/.test(s)) return null;                    // a file name ends in an extension
  return s;
}

export interface CoverCandidate { name: string; thumb: string; credit: Credit; }

/** Search Commons for pictures. Read-only, no login. Results come back in Commons' own relevance order. */
export async function searchCommonsImages(query: string, doFetch: typeof fetch = wmFetch, signal?: AbortSignal): Promise<CoverCandidate[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const params = new URLSearchParams({
    action: 'query', format: 'json', origin: '*', generator: 'search', gsrnamespace: '6', gsrlimit: '9',
    gsrsearch: `${q} filetype:bitmap`, prop: 'imageinfo', iiprop: 'url|extmetadata', iiextmetadatafilter: META_FIELDS, iiurlwidth: '320',
  });
  const r = await doFetch(`${COMMONS_ROOT}/w/api.php?${params}`, { signal });
  if (!r.ok) throw new I18nError('err.http', { host: 'commons.wikimedia.org', status: r.status });
  const pages = Object.values<any>((await r.json()).query?.pages ?? {}).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  return pages.map(p => ({
    name: String(p.title).replace(/^File:/, ''),
    thumb: p.imageinfo?.[0]?.thumburl ?? '',
    credit: creditFrom(p.imageinfo?.[0], `${COMMONS_ROOT}/wiki/${encodeURIComponent(p.title)}`),
  })).filter(c => c.thumb);
}

/** Does this file exist on Commons and is it a picture? Also gives the canonical name (redirects followed). */
export async function checkCommonsFile(name: string, doFetch: typeof fetch = wmFetch): Promise<{ exists: boolean; image: boolean; name: string }> {
  const params = new URLSearchParams({ action: 'query', format: 'json', origin: '*', titles: `File:${name}`, prop: 'imageinfo', iiprop: 'mime', redirects: '1' });
  const r = await doFetch(`${COMMONS_ROOT}/w/api.php?${params}`);
  if (!r.ok) throw new I18nError('err.http', { host: 'commons.wikimedia.org', status: r.status });
  const page = Object.values<any>((await r.json()).query?.pages ?? {})[0];
  if (!page || page.missing !== undefined || !page.imageinfo) return { exists: false, image: false, name };
  const mime = String(page.imageinfo[0]?.mime ?? '');
  return { exists: true, image: mime.startsWith('image/'), name: String(page.title).replace(/^File:/, '') };
}

/** Credits for several files in one request (campaign lists show many covers at once). Keys are the names asked for. */
export async function fileCredits(names: string[], doFetch: typeof fetch = wmFetch): Promise<Map<string, Credit>> {
  const unique = [...new Set(names)].slice(0, 50);
  const out = new Map<string, Credit>();
  if (!unique.length) return out;
  const params = new URLSearchParams({ action: 'query', format: 'json', origin: '*', titles: unique.map(n => `File:${n}`).join('|'), prop: 'imageinfo', iiprop: 'url|extmetadata', iiextmetadatafilter: META_FIELDS });
  const r = await doFetch(`${COMMONS_ROOT}/w/api.php?${params}`);
  if (!r.ok) throw new I18nError('err.http', { host: 'commons.wikimedia.org', status: r.status });
  const d = (await r.json()).query ?? {};
  const norm = new Map<string, string>();
  for (const n of d.normalized ?? []) norm.set(n.from, n.to);
  const byTitle = new Map<string, any>();
  for (const p of Object.values<any>(d.pages ?? {})) byTitle.set(p.title, p);
  for (const name of unique) {
    const p = byTitle.get(norm.get(`File:${name}`) ?? `File:${name}`);
    out.set(name, creditFrom(p?.imageinfo?.[0], commonsFilePage(name)));
  }
  return out;
}
