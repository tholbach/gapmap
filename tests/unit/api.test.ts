import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The server reads its settings when it is imported, so set them first and import afterwards.
const SECRET = 'test-secret';
const dir = mkdtempSync(join(tmpdir(), 'gapmap-test-'));
let app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> };

let makeSession: (user: string) => string;
let SESSION_COOKIE: string;
let saveCampaign: (c: any, user: string) => unknown;

beforeAll(async () => {
  vi.stubEnv('GAPMAP_DB', join(dir, 'test.db'));
  vi.stubEnv('SESSION_SECRET', SECRET);
  vi.stubEnv('DEV_LOGIN', '');
  vi.stubEnv('CONTACT_URL', 'https://example.org/contact');
  vi.stubEnv('BASE_URL', 'http://localhost:5173');       // Vitest sets BASE_URL to "/" itself
  vi.stubEnv('TRUST_PROXY', '1');
  ({ app } = await import('../../server/app'));
  ({ createSession: makeSession } = await import('../../server/sessions'));
  ({ SESSION_COOKIE } = await import('../../server/auth'));
  ({ saveCampaign } = await import('../../server/db'));
  // These tests exercise capacity limits (50 maps, 500 places), so lift the flood limits here. security.test.ts uses the real ones.
  const { LIMITS } = await import('../../server/security');
  Object.assign(LIMITS, { read: 1e9, write: 1e9, auth: 1e9, expensive: 1e9, userWrite: 1e9 });
});
afterAll(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

/** A real login session, created the way the server creates one. */
const sessions = new Map<string, string>();
const cookieFor = (user: string) => {
  if (!sessions.has(user)) sessions.set(user, makeSession(user));
  return `${SESSION_COOKIE}=${sessions.get(user)}`;
};
const ANON = {} as Record<string, string>;
const as = (user: string | null, lang = 'en') => ({ ...(user ? { cookie: cookieFor(user) } : ANON), 'X-Lang': lang, 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.7' });
const call = async (method: string, path: string, user: string | null, body?: unknown, lang = 'en') => {
  const res = await app.request(path, { method, headers: as(user, lang), body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text };
};
const start = { lat: 40.9, lon: -5.6, zoom: 9 };
const newMap = async (user: string, title = 'My tour') => (await call('POST', '/api/maps', user, { title, start })).json.slug as string;

describe('campaigns open only by link', () => {
  const base = { title: 'Hidden tour', description: '', sparql: 'x', props: ['P18'], start, items: [] };
  it('are left out of the public list but open for anyone with the link, and the owner still sees them', async () => {
    saveCampaign({ ...base, slug: 'listed-one', visibility: undefined } as any, 'alice');
    saveCampaign({ ...base, slug: 'hidden-one', visibility: 'unlisted' } as any, 'alice');
    const list = (await call('GET', '/api/campaigns', null)).text;
    expect(list).toContain('listed-one');
    expect(list).not.toContain('hidden-one');
    expect((await call('GET', '/api/campaigns/hidden-one', null)).status).toBe(200);
    const mine = (await call('GET', '/api/my-campaigns', 'alice')).json as any[];
    expect(mine.find(c => c.slug === 'hidden-one')).toMatchObject({ visibility: 'unlisted' });
    expect(mine.find(c => c.slug === 'listed-one').visibility).toBeUndefined();
  });
  it('refuses a visibility that does not exist, and does not let a campaign become a private map', async () => {
    for (const visibility of ['private', 'secret', 5]) {
      const r = await call('PUT', '/api/campaigns/hidden-two?create=1', 'alice', { ...base, visibility });
      expect(r.status, String(visibility)).toBe(400);
    }
  });
});

describe('login and basics', () => {
  it('knows nobody until a signed cookie is sent', async () => {
    expect((await call('GET', '/api/me', null)).json.user).toBeNull();
    expect((await call('GET', '/api/me', 'alice')).json.user).toBe('alice');
  });

  it('ignores forged, tampered or unknown session tokens', async () => {
    const real = cookieFor('alice').split('=')[1];
    const flipped = real.slice(0, -1) + (real.endsWith('A') ? 'B' : 'A');
    for (const token of ['', 'alice', 'x'.repeat(43), real.slice(0, 20), flipped, `${real}extra`]) {
      const r = await app.request('/api/me', { headers: { cookie: `${SESSION_COOKIE}=${token}`, 'X-Forwarded-For': '203.0.113.7' } });
      expect(((await r.json()) as any).user, token.slice(0, 12)).toBeNull();
    }
    // the old signed-name cookie of earlier versions no longer logs anybody in
    const legacy = await app.request('/api/me', { headers: { cookie: 'gm_user=YWxpY2U.whatever', 'X-Forwarded-For': '203.0.113.7' } });
    expect(((await legacy.json()) as any).user).toBeNull();
  });

  it('the local dev login does not exist unless it is switched on', async () => {
    expect((await call('GET', '/api/auth/dev-login', null)).status).toBe(404);
    expect((await call('GET', '/api/me', null)).json.devLogin).toBe(false);
  });

  it('shares the operator contact and tells nothing it was not given', async () => {
    expect((await call('GET', '/api/config', null)).json).toEqual({ contact: 'https://example.org/contact', source: null });
  });
});

describe('private maps are private', () => {
  it('needs a login to create one', async () => {
    expect((await call('POST', '/api/maps', null, { title: 'x', start })).status).toBe(401);
  });

  it('only the owner can see a private map, its items or find it in a list', async () => {
    const slug = await newMap('alice', 'Secret plans');
    expect(slug).toMatch(/^m-[0-9a-f]{10}$/);
    expect((await call('GET', `/api/campaigns/${slug}`, 'alice')).json).toMatchObject({ title: 'Secret plans', visibility: 'private', owner: 'alice' });
    for (const who of [null, 'bob']) {
      expect((await call('GET', `/api/campaigns/${slug}`, who)).status, String(who)).toBe(404);
      expect((await call('GET', `/api/campaigns/${slug}/items`, who)).status, String(who)).toBe(404);
    }
    expect((await call('GET', '/api/campaigns', null)).text).not.toContain(slug);
    expect((await call('GET', '/api/campaigns', 'alice')).text).not.toContain(slug);             // the public list never shows private maps
    expect((await call('GET', '/api/my-maps', 'alice')).json.map((m: any) => m.slug)).toContain(slug);
    expect((await call('GET', '/api/my-maps', 'bob')).json).toEqual([]);
  });

  it('other people cannot change or delete it, and learn nothing from the answer', async () => {
    const slug = await newMap('alice');
    for (const [method, path, body] of [['POST', `/api/maps/${slug}/items`, { qid: 'Q42' }], ['PATCH', `/api/maps/${slug}`, { title: 'hacked' }], ['DELETE', `/api/campaigns/${slug}`, undefined], ['DELETE', `/api/maps/${slug}/items/Q42`, undefined]] as const) {
      expect((await call(method, path, 'bob', body)).status, `${method} ${path}`).toBe(404);
      expect((await call(method, path, null, body)).status, `anonymous ${method} ${path}`).toBe(401);
    }
    expect((await call('GET', `/api/campaigns/${slug}`, 'alice')).json.title).toBe('My tour');
  });

  it('the public campaign editor cannot overwrite a private map', async () => {
    const slug = await newMap('alice');
    const put = await call('PUT', `/api/campaigns/${slug}`, 'alice', { title: 'x', sparql: 'SELECT ?item WHERE { ?item wdt:P31 wd:Q39614 } LIMIT 5', props: ['P18'], start });
    expect(put.status).toBe(400);
    expect((await call('GET', `/api/campaigns/${slug}`, 'alice')).json.visibility).toBe('private');
  });
});

describe('managing a private map', () => {
  it('adds each place once, removes it, renames and deletes the map', async () => {
    const slug = await newMap('carol');
    expect((await call('POST', `/api/maps/${slug}/items`, 'carol', { qid: 'Q42' })).json.items).toEqual(['Q42']);
    expect((await call('POST', `/api/maps/${slug}/items`, 'carol', { qid: 'Q42' })).json.items).toEqual(['Q42']);   // no duplicates
    expect((await call('POST', `/api/maps/${slug}/items`, 'carol', { qid: 'Q64' })).json.items).toEqual(['Q42', 'Q64']);
    expect((await call('DELETE', `/api/maps/${slug}/items/Q42`, 'carol')).json.items).toEqual(['Q64']);
    expect((await call('PATCH', `/api/maps/${slug}`, 'carol', { title: 'Renamed' })).status).toBe(200);
    expect((await call('GET', `/api/campaigns/${slug}`, 'carol')).json).toMatchObject({ title: 'Renamed', items: ['Q64'] });
    expect((await call('DELETE', `/api/campaigns/${slug}`, 'carol')).status).toBe(200);
    expect((await call('GET', `/api/campaigns/${slug}`, 'carol')).status).toBe(404);
  });

  it('accepts only real Wikidata item ids', async () => {
    const slug = await newMap('dave');
    for (const qid of ['', 'Q0', 'P18', 'Q42; DROP TABLE', 'q42', 'Q' + '9'.repeat(20), 42, null]) {
      expect((await call('POST', `/api/maps/${slug}/items`, 'dave', { qid })).status, String(qid)).toBe(400);
    }
  });

  it('needs a sensible name and start point', async () => {
    expect((await call('POST', '/api/maps', 'erin', { title: '   ', start })).status).toBe(400);
    expect((await call('POST', '/api/maps', 'erin', { title: 'x'.repeat(101), start })).status).toBe(400);
    expect((await call('POST', '/api/maps', 'erin', { title: 'ok', start: { lat: 'a' } })).status).toBe(400);
  });

  it('limits maps per person and places per map', async () => {
    for (let i = 0; i < 50; i++) expect((await call('POST', '/api/maps', 'frank', { title: `m${i}`, start })).status).toBe(200);
    expect((await call('POST', '/api/maps', 'frank', { title: 'one too many', start })).status).toBe(422);
    const slug = (await call('GET', '/api/my-maps', 'frank')).json[0].slug as string;
    for (let q = 1; q <= 500; q++) expect((await call('POST', `/api/maps/${slug}/items`, 'frank', { qid: `Q${q}` })).status).toBe(200);
    expect((await call('POST', `/api/maps/${slug}/items`, 'frank', { qid: 'Q501' })).status).toBe(422);
  });
});

describe('public campaigns: checks that run before anything reaches Wikidata', () => {
  const good = { title: 'T', description: '', sparql: 'SELECT ?item WHERE { ?item wdt:P31 wd:Q39614 } LIMIT 5', props: ['P18'], start };

  it('needs a login', async () => {
    expect((await call('PUT', '/api/campaigns/some-name', null, good)).status).toBe(401);
    expect((await call('POST', '/api/test', null, good)).status).toBe(401);
  });

  it('rejects bad web addresses, titles, queries and photo statements, in the caller language', async () => {
    expect((await call('PUT', '/api/campaigns/a', 'gina', good)).status).toBe(400);
    expect((await call('PUT', '/api/campaigns/ok-name', 'gina', { ...good, title: '' })).json.error).toMatch(/Title is required/);
    expect((await call('PUT', '/api/campaigns/ok-name', 'gina', { ...good, title: '' }, 'es')).json.error).toMatch(/título es obligatorio/);
    expect((await call('PUT', '/api/campaigns/ok-name', 'gina', { ...good, title: '' }, 'de')).json.error).toMatch(/Titel ist erforderlich/);
    expect((await call('PUT', '/api/campaigns/ok-name', 'gina', { ...good, sparql: 'SELECT ?item WHERE { ?item wdt:P31 wd:Q39614 }' })).json.error).toMatch(/LIMIT/);
    expect((await call('PUT', '/api/campaigns/ok-name', 'gina', { ...good, props: ['P999'] })).json.error).toMatch(/image statement/);
    expect((await call('PUT', '/api/campaigns/ok-name', 'gina', { ...good, categories: ['Bad [[name]]'] })).status).toBe(400);
    expect((await call('PUT', '/api/campaigns/ok-name', 'gina', { ...good, prefix: 'api' })).status).toBe(400);          // only c, of and in are address words
  });

  it('falls back to Accept-Language when the app does not say which language it wants', async () => {
    const r = await app.request('/api/campaigns/does-not-exist', { headers: { 'Accept-Language': 'de-DE,de;q=0.9' } });
    expect((await r.json() as any).error).toBe('Nicht gefunden.');
  });

  it('refuses to test a query that is not allowed', async () => {
    const r = await call('POST', '/api/test', 'gina', { sparql: 'DELETE WHERE { ?s ?p ?o }', props: ['P18'] });
    expect(r.status).toBe(400);
  });
});
