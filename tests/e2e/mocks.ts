import { DatabaseSync } from 'node:sqlite';
import type { Page, Route } from '@playwright/test';

/**
 * Stand-ins for every outside service the app talks to from the browser. The data is small and made up:
 * a few places around the middle of Madrid (the default map view), one Commons photo with a known author.
 */
/** A complete 1x1 GIF, so image elements really load. */
const PIXEL = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

export const CENTER = { lat: 40.4168, lon: -3.7038 };
export const PLACES = {
  Q101: { name: 'Test Chapel', lat: 40.4170, lon: -3.7040, photo: null },      // needs a photo, closest to the centre
  Q102: { name: 'Test Fountain', lat: 40.4200, lon: -3.7000, photo: null },
  Q103: { name: 'Test Bridge', lat: 40.4120, lon: -3.7100, photo: null },
  Q201: { name: 'Test Museum', lat: 40.4180, lon: -3.7020, photo: 'Test museum front.jpg' },
  Q202: { name: 'Test Castle', lat: 40.4150, lon: -3.7060, photo: 'Test castle.jpg' },
} as const;

const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
const bindings = (entries: Array<[string, { lat: number; lon: number }, string?]>) => ({
  results: { bindings: entries.map(([qid, p, file]) => ({
    item: { value: `http://www.wikidata.org/entity/${qid}` },
    coord: { value: `Point(${p.lon} ${p.lat})` },
    ...(file ? { v: { value: 'http://commons.wikimedia.org/wiki/Special:FilePath/' + encodeURIComponent(file) } } : {}),
  })) },
});

/** Markup that would run code if the app ever put it into the page unescaped. */
export const XSS = '<img src=x onerror="window.__xss=1">';
export const XSS2 = '"><script>window.__xss=1</script>';

/** `hostile`: every outside service answers with attack strings instead of honest data. */
export async function mockWorld(page: Page, opts: { photon?: unknown[]; hostile?: boolean } = {}) {
  const hostile = !!opts.hostile;
  // Map style and fonts: an empty, offline map is enough for these tests.
  // (Playwright tries the most recently added route first, so the general one goes first and the specific one after it.)
  await page.route('https://tiles.openfreemap.org/**', r => r.fulfill({ status: 200, contentType: 'application/x-protobuf', body: '' }));
  await page.route('https://tiles.openfreemap.org/styles/**', r => json(r, { version: 8, glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf', sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#e6eee6' } }] }));

  // Wikidata Query Service: items without a photo, and items with one.
  await page.route('https://query.wikidata.org/sparql*', r => {
    const q = new URL(r.request().url()).searchParams.get('query') ?? '';
    const all = Object.entries(PLACES);
    if (q.includes('FILTER NOT EXISTS')) return json(r, bindings(all.filter(([, p]) => !p.photo).map(([id, p]) => [id, p])));
    return json(r, bindings(all.filter(([, p]) => p.photo).map(([id, p]) => [id, p, p.photo!])));
  });

  // Wikidata API: names, descriptions and the item's own Commons category.
  await page.route('https://www.wikidata.org/w/api.php*', r => {
    const u = new URL(r.request().url()).searchParams;
    if (u.get('action') === 'wbgetclaims') {                                    // where is this item (for a link that names only the item)?
      const p = (PLACES as Record<string, { lat: number; lon: number }>)[u.get('entity') ?? ''];
      return json(r, { claims: p ? { P625: [{ mainsnak: { datavalue: { value: { latitude: p.lat, longitude: p.lon } } } }] } : {} });
    }
    const ids = (u.get('ids') ?? '').split('|').filter(Boolean);
    const entities = Object.fromEntries(ids.map(id => {
      const place = (PLACES as Record<string, { name: string }>)[id];
      return [id, {
        labels: { en: { value: hostile ? `Evil ${XSS}` : place?.name ?? id }, de: { value: place?.name ?? id } },
        descriptions: { en: { value: hostile ? XSS2 : 'a place for testing' }, de: { value: 'ein Ort zum Testen' } },
        claims: { P373: [{ mainsnak: { datavalue: { value: 'Test category' } } }] },
        sitelinks: {},
      }];
    }));
    return json(r, { entities });
  });

  // Commons: nearby photos (with credits), category checks and credits by file name.
  await page.route('https://commons.wikimedia.org/w/api.php*', r => {
    const u = new URL(r.request().url()).searchParams;
    const meta = hostile
      ? { Artist: { value: `<a href="javascript:window.__xss=1">${XSS}</a>` }, LicenseShortName: { value: XSS2 }, LicenseUrl: { value: 'javascript:window.__xss=1' } }
      : { Artist: { value: '<a href="//commons.wikimedia.org/wiki/User:Jane_Doe">Jane Doe</a>' }, LicenseShortName: { value: 'CC BY-SA 4.0' }, LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0' } };
    if (u.get('generator') === 'geosearch') {
      return json(r, { query: { pages: {
        1: { title: 'File:Nearby one.jpg', coordinates: [{ lat: 40.4171, lon: -3.7041 }], categories: [{ title: 'Category:Test category' }], imageinfo: [{ thumburl: `data:image/gif;base64,${PIXEL}`, descriptionurl: 'https://commons.wikimedia.org/wiki/File:Nearby_one.jpg', extmetadata: meta }] },
      } } });
    }
    if (u.get('generator') === 'search') {
      return json(r, { query: { pages: {
        1: { title: 'File:Segovia aqueduct.jpg', index: 1, imageinfo: [{ thumburl: `data:image/gif;base64,${PIXEL}`, descriptionurl: 'https://commons.wikimedia.org/wiki/File:Segovia_aqueduct.jpg', extmetadata: meta }] },
        2: { title: 'File:Segovia old town.jpg', index: 2, imageinfo: [{ thumburl: `data:image/gif;base64,${PIXEL}`, descriptionurl: 'https://commons.wikimedia.org/wiki/File:Segovia_old_town.jpg', extmetadata: meta }] },
      } } });
    }
    const titles = (u.get('titles') ?? '').split('|');
    if (titles[0].startsWith('File:') && u.get('iiprop') === 'mime') {       // does the file exist, and is it a picture?
      return json(r, { query: { pages: { 1: { title: titles[0], imageinfo: [{ mime: 'image/jpeg' }] } } } });
    }
    if (titles[0].startsWith('Category:')) {
      return json(r, { query: { pages: Object.fromEntries(titles.map((t, i) => [i + 1, { title: t, categories: [] }])) } });
    }
    if (titles[0].startsWith('File:')) {                                       // credits, for one or several files
      return json(r, { query: { pages: Object.fromEntries(titles.map((title, i) => [i + 1, { title, imageinfo: [{ descriptionurl: 'https://commons.wikimedia.org/wiki/File:' + encodeURIComponent(title.slice(5).replace(/ /g, '_')), extmetadata: meta }] }])) } });
    }
    return json(r, { query: { pages: {} } });
  });
  await page.route('https://commons.wikimedia.org/wiki/Special:FilePath/**', r => r.fulfill({ status: 200, contentType: 'image/gif', body: Buffer.from(PIXEL, 'base64') }));

  // The campaign editor tests its query by itself after a short pause; by default that answers quickly and never reaches Wikidata.
  await page.route('**/api/test', r => r.fulfill({ json: { items: 3, missing: 2, warnings: [] } }));

  // Photon place search.
  const found = opts.photon ?? (hostile
    ? [{ geometry: { coordinates: [-4.1, 40.9] }, properties: { name: XSS, osm_key: 'place', osm_value: 'city', state: XSS2, country: XSS } }]
    : [{ geometry: { coordinates: [-4.1183, 40.9429] }, properties: { name: 'Segovia', osm_key: 'place', osm_value: 'city', state: 'Castilla y León', country: 'España', extent: [-4.15, 40.96, -4.09, 40.92] } }]);
  await page.route('https://photon.komoot.io/api/*', r => json(r, { features: found }));
}

/** Log in as a made-up user through the local-only dev login that the test server switches on. */
export async function devLogin(page: Page, user: string) {
  await page.goto(`/api/auth/dev-login?user=${user}`);
}

/** Skip the first-visit welcome card (it has its own test). */
export async function skipWelcome(page: Page) {
  await page.addInitScript(() => { try { localStorage.setItem('gm_welcome', '1'); } catch { /* ignore */ } });
}

/**
 * Put a campaign (and its cached item list, so the server never asks Wikidata) straight into a test database.
 * `owner` and every text may be an attack string: this bypasses the validation of the API on purpose.
 */
export function seedCampaign(dbPath: string, slug: string, owner: string, campaign: Record<string, unknown> & { sparql: string; props: string[] }, items: object[]) {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout = 5000');
  db.prepare('INSERT OR REPLACE INTO campaigns (slug, owner, json, created) VALUES (?,?,?,?)').run(slug, owner, JSON.stringify(campaign), Date.now());
  const signature = JSON.stringify([campaign.sparql, [...campaign.props].sort(), []]);
  db.prepare('INSERT OR REPLACE INTO item_cache (slug, signature, items, updated, error, last_attempt) VALUES (?,?,?,?,NULL,?)').run(slug, signature, JSON.stringify(items), Date.now(), Date.now());
  db.close();
}

/** The five test places as the campaign cache stores them (three without a photo, two with). */
export const placeItems = () => Object.entries(PLACES).map(([qid, p]) => ({ qid, label: p.name, lat: p.lat, lon: p.lon, have: p.photo ? { P18: p.photo } : {} }));
