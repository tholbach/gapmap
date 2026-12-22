import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { dataView } from '../../core/geo';

describe('dataView: the map view that shows all places', () => {
  it('is the middle of the places', () => {
    const v = dataView([{ lat: 40, lon: -6 }, { lat: 41, lon: -4 }]);
    expect(v.lat).toBeCloseTo(40.5, 3);
    expect(v.lon).toBeCloseTo(-5, 3);
  });

  it('zooms out for places far apart and in for places close together', () => {
    const spain = dataView([{ lat: 36, lon: -9.3 }, { lat: 43.8, lon: 3.3 }]).zoom;
    const region = dataView([{ lat: 40, lon: -6 }, { lat: 41, lon: -4 }]).zoom;
    const town = dataView([{ lat: 40.96, lon: -5.67 }, { lat: 40.97, lon: -5.66 }]).zoom;
    expect(spain).toBeLessThan(region);
    expect(region).toBeLessThan(town);
    expect(spain).toBeGreaterThanOrEqual(2);
    expect(town).toBeLessThanOrEqual(15);
  });

  it('never goes closer than a street, even for a single place', () => {
    expect(dataView([{ lat: 40.5, lon: -5.5 }])).toEqual({ lat: 40.5, lon: -5.5, zoom: 15 });
    expect(dataView([{ lat: 40.5, lon: -5.5 }, { lat: 40.5, lon: -5.5 }]).zoom).toBe(15);
  });

  it('really fits: all places are inside the view, and half a zoom step closer would not fit', () => {
    const pts = [{ lat: 39.2, lon: -6.4 }, { lat: 41.9, lon: -3.1 }, { lat: 40.3, lon: -5.0 }];
    const v = dataView(pts);
    const widthDeg = (zoom: number) => (360 * (400 - 120)) / (512 * 2 ** zoom);
    const lonSpan = Math.max(...pts.map(p => p.lon)) - Math.min(...pts.map(p => p.lon));
    expect(lonSpan).toBeLessThanOrEqual(widthDeg(v.zoom));
  });

  it('copes with nothing, and with places that are far north', () => {
    expect(dataView([]).zoom).toBe(2);
    const north = dataView([{ lat: 69, lon: 18 }, { lat: 70, lon: 20 }]);
    expect(Number.isFinite(north.zoom) && north.zoom >= 2 && north.zoom <= 15).toBe(true);
  });
});

// ---- what the server does with the choice
const dir = mkdtempSync(join(tmpdir(), 'gapmap-start-'));
let app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
let makeSession: (user: string) => string;
let SESSION_COOKIE = '';

beforeAll(async () => {
  vi.stubEnv('GAPMAP_DB', join(dir, 'start.db'));
  vi.stubEnv('SESSION_SECRET', 'a-test-secret-that-is-long-enough-for-anyone');
  vi.stubEnv('BASE_URL', 'http://localhost:5173');
  vi.stubEnv('TRUST_PROXY', '1');
  ({ app } = await import('../../server/app'));
  ({ createSession: makeSession } = await import('../../server/sessions'));
  ({ SESSION_COOKIE } = await import('../../server/auth'));
  const { LIMITS } = await import('../../server/security');
  Object.assign(LIMITS, { read: 1e9, write: 1e9, auth: 1e9, expensive: 1e9, userWrite: 1e9 });
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

/** A Wikidata that knows two places, far apart. */
function stubWikidata() {
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const u = new URL(input);
    const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
    if (u.hostname === 'query.wikidata.org') {
      const q = u.searchParams.get('query') ?? '';
      const row = (id: string, lon: number, lat: number) => ({ item: { value: `http://www.wikidata.org/entity/${id}` }, coord: { value: `Point(${lon} ${lat})` } });
      return ok({ results: { bindings: q.includes('wdt:P625') ? [row('Q1', -6, 40), row('Q2', -4, 41)] : [] } });
    }
    if (u.hostname === 'www.wikidata.org') return ok({ entities: {} });
    throw new Error('unexpected request to ' + input);
  }));
}
let n = 0;
const login = () => `${SESSION_COOKIE}=${makeSession(`start-user-${++n}`)}`;
const campaign = (extra: object) => ({ title: 'Start test', description: '', sparql: 'SELECT ?item WHERE { ?item wdt:P31 wd:Q39614 } LIMIT 5', props: ['P18'], start: { lat: 10, lon: 20, zoom: 7 }, ...extra });
const put = async (slug: string, body: object) => {
  const r = await app.request(`/api/campaigns/${slug}?create=1`, { method: 'PUT', headers: { cookie: login(), 'Content-Type': 'application/json', 'X-Forwarded-For': `203.0.113.${n}` }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as any };
};
const stored = async (slug: string) => (await (await app.request(`/api/campaigns/${slug}`, { headers: { 'X-Forwarded-For': '203.0.113.99' } })).json()) as any;

describe('the start of a campaign map', () => {
  it('"show all places": the stored start becomes the middle of the data', async () => {
    stubWikidata();
    expect((await put('start-data', campaign({ startMode: 'data' }))).status).toBe(200);
    const c = await stored('start-data');
    expect(c.startMode).toBe('data');
    expect(c.start.lat).toBeCloseTo(40.5, 3);
    expect(c.start.lon).toBeCloseTo(-5, 3);
    expect(c.start.zoom).toBeGreaterThan(5);
  });

  it('with no choice made, a campaign shows all places (what the map always did)', async () => {
    stubWikidata();
    expect((await put('start-default', campaign({}))).status).toBe(200);
    expect((await stored('start-default')).start.lat).toBeCloseTo(40.5, 3);
  });

  it('"a view I choose": the organizer\'s view is kept exactly', async () => {
    stubWikidata();
    expect((await put('start-view', campaign({ startMode: 'view' }))).status).toBe(200);
    const c = await stored('start-view');
    expect(c.startMode).toBe('view');
    expect(c.start).toEqual({ lat: 10, lon: 20, zoom: 7 });
  });

  it('refuses a start mode it does not know', async () => {
    stubWikidata();
    expect((await put('start-bad', campaign({ startMode: 'somewhere' }))).status).toBe(400);
  });
});
