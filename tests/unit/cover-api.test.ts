import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'gapmap-cover-'));
let app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
let makeSession: (user: string) => string;
let SESSION_COOKIE = '';

beforeAll(async () => {
  vi.stubEnv('GAPMAP_DB', join(dir, 'cover.db'));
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

/** Stand-ins for the services the server asks while saving a campaign. */
function stubServices(commons: (params: URLSearchParams) => unknown | 'down') {
  const calls = { commons: 0, wikidata: 0 };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const u = new URL(input);
    const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
    if (u.hostname === 'commons.wikimedia.org') {
      calls.commons++;
      const r = commons(u.searchParams);
      return r === 'down' ? { ok: false, status: 500, json: async () => ({}) } : ok(r);      // 500, not 503: the server's fetch retries a 503 after a real 2 second pause
    }
    if (u.hostname === 'query.wikidata.org') {
      calls.wikidata++;
      const q = u.searchParams.get('query') ?? '';
      return ok({ results: { bindings: q.includes('wdt:P625') ? [{ item: { value: 'http://www.wikidata.org/entity/Q5' }, coord: { value: 'Point(-5.6 40.9)' } }] : [] } });
    }
    if (u.hostname === 'www.wikidata.org') return ok({ entities: { Q5: { labels: { en: { value: 'Test place' } } } } });
    throw new Error('unexpected request to ' + input);
  }));
  return calls;
}

let n = 0;
const login = () => { const user = `cover-user-${++n}`; return { user, cookie: `${SESSION_COOKIE}=${makeSession(user)}` }; };
const body = (extra: object) => ({ title: 'Cover test', description: '', sparql: 'SELECT ?item WHERE { ?item wdt:P31 wd:Q39614 } LIMIT 5', props: ['P18'], start: { lat: 40, lon: -5, zoom: 9 }, ...extra });
const put = async (cookie: string, slug: string, b: object, create = true) => {
  const r = await app.request(`/api/campaigns/${slug}${create ? '?create=1' : ''}`, { method: 'PUT', headers: { cookie, 'Content-Type': 'application/json', 'X-Forwarded-For': `203.0.113.${n}` }, body: JSON.stringify(b) });
  return { status: r.status, json: (await r.json()) as any };
};
const get = async (path: string, cookie?: string) => (await app.request(path, { headers: { ...(cookie ? { cookie } : {}), 'X-Forwarded-For': '203.0.113.200' } })).json() as Promise<any>;

const exists = (title: string, mime = 'image/jpeg') => ({ query: { pages: { 1: { title: `File:${title}`, imageinfo: [{ mime }] } } } });
const missing = { query: { pages: { '-1': { title: 'File:Nope.jpg', missing: '' } } } };

describe('the cover photo of a campaign', () => {
  it('refuses something that is not a Commons file before asking anybody', async () => {
    const calls = stubServices(() => exists('x.jpg'));
    const { cookie } = login();
    const r = await put(cookie, 'cover-garbage', body({ cover: 'https://example.org/evil.jpg' }));
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/cover photo was not found/i);
    expect(calls).toEqual({ commons: 0, wikidata: 0 });
  });

  it('refuses a file that does not exist on Commons, without bothering Wikidata', async () => {
    const calls = stubServices(() => missing);
    const { cookie } = login();
    const r = await put(cookie, 'cover-missing', body({ cover: 'Nope.jpg' }));
    expect(r.status).toBe(422);
    expect(calls.wikidata).toBe(0);
  });

  it('refuses a file that is not a picture', async () => {
    stubServices(() => exists('Paper.pdf', 'application/pdf'));
    const { cookie } = login();
    expect((await put(cookie, 'cover-pdf', body({ cover: 'Paper.pdf' }))).status).toBe(422);
  });

  it('says so, and saves nothing, when Commons cannot be reached', async () => {
    stubServices(() => 'down');
    const { cookie } = login();
    const r = await put(cookie, 'cover-down', body({ cover: 'Fine.jpg' }));
    expect(r.status).toBe(502);
    expect(r.json.error).toMatch(/Could not check the cover photo/);
    expect((await app.request('/api/campaigns/cover-down')).status).toBe(404);
  });

  it('answers in the visitor language', async () => {
    stubServices(() => missing);
    const { cookie } = login();
    const r = await app.request('/api/campaigns/cover-de?create=1', { method: 'PUT', headers: { cookie, 'Content-Type': 'application/json', 'X-Lang': 'de', 'X-Forwarded-For': '203.0.113.9' }, body: JSON.stringify(body({ cover: 'Nope.jpg' })) });
    expect(((await r.json()) as any).error).toMatch(/Titelbild/);
  });

  it('stores a good cover under its canonical name and shows it in the public list', async () => {
    stubServices(() => exists('Test cover.jpg'));
    const { cookie } = login();
    const r = await put(cookie, 'cover-good', body({ cover: 'file:test_cover.jpg' }));
    expect(r.status).toBe(200);
    expect((await get('/api/campaigns/cover-good')).cover).toBe('Test cover.jpg');
    const list = await get('/api/campaigns');
    expect(list.find((c: any) => c.slug === 'cover-good').cover).toBe('Test cover.jpg');
  });

  it('does not ask Commons again when the cover has not changed, and removing it works', async () => {
    const calls = stubServices(() => exists('Test cover.jpg'));
    const { cookie } = login();
    await put(cookie, 'cover-keep', body({ cover: 'Test cover.jpg' }));
    const before = { ...calls };
    const same = await put(cookie, 'cover-keep', body({ cover: 'Test cover.jpg', title: 'New title' }), false);
    expect(same.status).toBe(200);
    expect(calls.commons).toBe(before.commons);                              // unchanged cover: no new check
    const removed = await put(cookie, 'cover-keep', body({ title: 'New title' }), false);
    expect(removed.status).toBe(200);
    expect((await get('/api/campaigns/cover-keep')).cover).toBeUndefined();
    expect((await get('/api/campaigns')).find((c: any) => c.slug === 'cover-keep').cover).toBeUndefined();
  });

  it('a campaign needs no cover at all', async () => {
    stubServices(() => { throw new Error('Commons must not be asked'); });
    expect((await put(login().cookie, 'cover-none', body({}))).status).toBe(200);
    expect((await put(login().cookie, 'cover-empty', body({ cover: '   ' }))).status).toBe(200);     // (one Wikidata run per user every 10 seconds, so two users)
  });
});
