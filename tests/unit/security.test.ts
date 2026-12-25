import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkUserQuery } from '../../core/validate';
import type { Campaign } from '../../core/types';

const dir = mkdtempSync(join(tmpdir(), 'gapmap-sec-'));
let app: { request: (path: string, init?: RequestInit, env?: unknown) => Response | Promise<Response> };
let sessions: typeof import('../../server/sessions');
let security: typeof import('../../server/security');
let dbm: typeof import('../../server/db');
let cache: typeof import('../../server/cache');
let SESSION_COOKIE = '';
const SECRET = 'a-test-secret-that-is-long-enough-for-anyone';
const REAL_LIMITS = { read: 600, write: 60, auth: 20, expensive: 10, userWrite: 60 };

beforeAll(async () => {
  vi.stubEnv('GAPMAP_DB', join(dir, 'sec.db'));
  vi.stubEnv('SESSION_SECRET', SECRET);
  vi.stubEnv('BASE_URL', 'http://localhost:5173');       // Vitest sets BASE_URL to "/" itself
  vi.stubEnv('TRUST_PROXY', '1');
  vi.stubEnv('DEV_LOGIN', '');
  ({ app } = await import('../../server/app'));
  sessions = await import('../../server/sessions');
  security = await import('../../server/security');
  dbm = await import('../../server/db');
  cache = await import('../../server/cache');
  ({ SESSION_COOKIE } = await import('../../server/auth'));
});
afterAll(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { security.resetRateLimits(); Object.assign(security.LIMITS, REAL_LIMITS); vi.stubEnv('TRUST_PROXY', '1'); });

let ipCounter = 0;
const freshIp = () => `198.51.100.${(++ipCounter % 250) + 1}`;
const cookie = (token: string) => `${SESSION_COOKIE}=${token}`;
const headers = (o: Record<string, string> = {}) => ({ 'X-Forwarded-For': freshIp(), 'Content-Type': 'application/json', ...o });
const start = { lat: 1, lon: 1, zoom: 5 };

describe('response headers', () => {
  it('API answers are never cached and carry the standard protections', async () => {
    const r = await app.request('/api/me', { headers: headers() });
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('x-frame-options')).toBe('DENY');
    expect(r.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(r.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(r.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(r.headers.get('permissions-policy')).toContain('geolocation=(self)');
    expect(r.headers.get('permissions-policy')).toContain('camera=()');
    expect(r.headers.has('x-powered-by')).toBe(false);
    expect(r.headers.has('server')).toBe(false);
  });

  it('pages get a strict Content Security Policy: our own scripts and styles only, no inline code, no framing', async () => {
    const csp = (await app.request('/some-page')).headers.get('content-security-policy')!;
    const d = Object.fromEntries(csp.split('; ').map(x => [x.split(' ')[0], x.split(' ').slice(1).join(' ')]));
    expect(d['default-src']).toBe("'none'");
    expect(d['script-src']).toBe("'self'");
    expect(d['style-src']).toBe("'self'");
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|\*/);
    expect(d['font-src']).toBe("'self'");
    expect(d['worker-src']).toBe("'self' blob:");
    expect(d['frame-ancestors']).toBe("'none'");
    expect(d['object-src']).toBe("'none'");
    expect(d['base-uri']).toBe("'none'");
    // the page may only talk to the services GapMap uses
    expect(d['connect-src'].split(' ').sort()).toEqual(["'self'", 'https://commons.wikimedia.org', 'https://photon.komoot.io', 'https://query.wikidata.org', 'https://tiles.openfreemap.org', 'https://www.wikidata.org'].sort());
    expect(d['img-src']).not.toMatch(/https:\s|https:$/);          // never "any https image"
    // Commons pictures: thumbnails come from thumb.wikimedia.org (a blocked host here left every photo empty), originals from upload.
    for (const host of ['https://thumb.wikimedia.org', 'https://upload.wikimedia.org', 'https://commons.wikimedia.org']) expect(d['img-src'].split(' '), host).toContain(host);
  });
});

describe('sessions', () => {
  it('a token works until it is ended, and ending it really revokes it', async () => {
    const token = sessions.createSession('sess-user');
    expect(sessions.sessionUser(token)).toBe('sess-user');
    const out = await app.request('/api/auth/logout', { method: 'POST', headers: headers({ cookie: cookie(token) }) });
    expect(out.status).toBe(200);
    expect(sessions.sessionUser(token)).toBeNull();                  // a stolen copy of the cookie is dead, too
    const me = await app.request('/api/me', { headers: headers({ cookie: cookie(token) }) });
    expect(((await me.json()) as any).user).toBeNull();
  });

  it('the database stores only a hash, so a leaked database does not leak logins', () => {
    const token = sessions.createSession('hash-user');
    const rows = dbm.sqlite.prepare('SELECT id_hash FROM sessions WHERE user = ?').all('hash-user') as { id_hash: string }[];
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) { expect(r.id_hash).not.toBe(token); expect(r.id_hash).toMatch(/^[0-9a-f]{64}$/); }
    expect(JSON.stringify(dbm.sqlite.prepare('SELECT * FROM sessions').all())).not.toContain(token);
  });

  it('expires after 30 days and after 14 idle days', () => {
    const a = sessions.createSession('exp-user'), b = sessions.createSession('exp-user');
    const rows = dbm.sqlite.prepare('SELECT id_hash FROM sessions WHERE user = ? ORDER BY created').all('exp-user') as { id_hash: string }[];
    dbm.sqlite.prepare('UPDATE sessions SET expires = ? WHERE id_hash = ?').run(Date.now() - 1, rows[0].id_hash);
    dbm.sqlite.prepare('UPDATE sessions SET last_seen = ? WHERE id_hash = ?').run(Date.now() - 15 * 24 * 3600_000, rows[1].id_hash);
    expect(sessions.sessionUser(a)).toBeNull();
    expect(sessions.sessionUser(b)).toBeNull();
  });

  it('keeps at most 10 logins per person and can end them all', () => {
    const tokens = Array.from({ length: 12 }, () => sessions.createSession('many-user'));
    const alive = tokens.filter(t => sessions.sessionUser(t));
    expect(alive).toHaveLength(10);
    expect(sessions.sessionUser(tokens[0])).toBeNull();               // the oldest was dropped
    expect(sessions.destroyUserSessions('many-user')).toBe(10);
    expect(tokens.every(t => sessions.sessionUser(t) === null)).toBe(true);
  });

  it('every login is a new session', () => {
    expect(sessions.createSession('same-user')).not.toBe(sessions.createSession('same-user'));
  });

  it('a login handshake with a wrong state, or none, is refused without details', async () => {
    const sign = (v: string) => { const p = Buffer.from(v).toString('base64url'); return `${p}.${createHmac('sha256', SECRET).update(p).digest('base64url')}`; };
    const none = await app.request('/api/auth/callback?code=abc&state=xyz', { headers: headers() });
    expect(none.status).toBe(400);
    const bad = await app.request('/api/auth/callback?code=abc&state=WRONG', { headers: headers({ cookie: `gm_pkce=${sign(JSON.stringify({ verifier: 'v', state: 'right' }))}` }) });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toBe('Login failed. Please try again.');
    const forged = await app.request('/api/auth/callback?code=abc&state=right', { headers: headers({ cookie: `gm_pkce=${Buffer.from(JSON.stringify({ verifier: 'v', state: 'right' })).toString('base64url')}.AAAA` }) });
    expect(forged.status).toBe(400);                                  // an unsigned handshake cookie is worthless
  });

  it('the local dev login stays off unless switched on, and refuses non-local callers', async () => {
    const local = { incoming: { socket: { remoteAddress: '127.0.0.1' } } };
    expect((await app.request('/api/auth/dev-login', { headers: headers() }, local)).status).toBe(404);   // off
    vi.stubEnv('DEV_LOGIN', '1');
    try {
      const ok = await app.request('/api/auth/dev-login?user=local-dev', { headers: headers() }, local);
      expect(ok.status).toBe(302);
      expect(ok.headers.get('set-cookie')).toMatch(/HttpOnly/i);
      expect(ok.headers.get('set-cookie')).toMatch(/SameSite=Lax/i);
      expect((await app.request('/api/auth/dev-login', { headers: headers() }, { incoming: { socket: { remoteAddress: '192.168.1.50' } } })).status).toBe(404);
      // through the development web server: only when that server says the browser itself is on this computer
      expect((await app.request('/api/auth/dev-login', { headers: headers({ 'x-gapmap-client-local': '1' }) }, local)).status).toBe(302);
      expect((await app.request('/api/auth/dev-login', { headers: headers({ 'x-gapmap-client-local': '0' }) }, local)).status).toBe(404);   // a phone on the Wi-Fi
      expect((await app.request('/api/auth/dev-login', { headers: headers({ 'x-gapmap-client-local': 'yes' }) }, local)).status).toBe(404);
      const me = await app.request('/api/me', { headers: headers({ 'x-gapmap-client-local': '0' }) }, local);
      expect(((await me.json()) as any).devLogin).toBe(false);                                                 // and the page does not even offer it
      vi.stubEnv('NODE_ENV', 'production');
      expect((await app.request('/api/auth/dev-login', { headers: headers({ Host: 'localhost:5173' }) }, local)).status).toBe(404);   // never in production
    } finally { vi.stubEnv('DEV_LOGIN', ''); vi.stubEnv('NODE_ENV', 'test'); }
  });
});

describe('cross-site request forgery', () => {
  const token = () => sessions.createSession('csrf-user');
  // A browser always announces the size of a body, so the test does the same.
  const post = (extra: Record<string, string>, body: string = JSON.stringify({ title: 'x', start })) =>
    app.request('/api/maps', { method: 'POST', headers: headers({ cookie: cookie(token()), 'Content-Length': String(Buffer.byteLength(body)), ...extra }), body });

  it('blocks state-changing requests that come from another site', async () => {
    expect((await post({ Origin: 'https://evil.example' })).status).toBe(403);
    expect((await post({ Origin: 'null' })).status).toBe(403);
    expect((await post({ 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
    expect((await post({ 'Sec-Fetch-Site': 'same-site' })).status).toBe(403);
  });

  it('lets our own pages through', async () => {
    expect((await post({ Origin: 'http://localhost:5173', Host: 'localhost:5173', 'Sec-Fetch-Site': 'same-origin' })).status).toBe(200);
    expect((await post({ Origin: 'http://192.168.1.56:5173', Host: '192.168.1.56:5173' })).status).toBe(200);      // same origin on another address
    expect((await post({})).status).toBe(200);                                                                      // non-browser clients send no Origin
  });

  it('requires JSON for bodies, which a cross-site HTML form cannot send', async () => {
    expect((await post({ 'Content-Type': 'text/plain' }, '{"title":"x"}')).status).toBe(415);
    expect((await post({ 'Content-Type': 'application/x-www-form-urlencoded' }, 'title=x')).status).toBe(415);
  });

  it('does not mistake an empty POST (log out, refresh) for a body that needs JSON', async () => {
    const t = sessions.createSession('empty-post');
    const out = await app.request('/api/auth/logout', { method: 'POST', headers: headers({ cookie: cookie(t), 'Content-Length': '0', Origin: 'http://localhost:5173' }) });
    expect(out.status).toBe(200);
    expect(sessions.sessionUser(t)).toBeNull();
  });

  it('never blocks reads', async () => {
    const r = await app.request('/api/campaigns', { headers: headers({ Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' }) });
    expect(r.status).toBe(200);
  });

  it('answers in the visitor language', async () => {
    const r = await post({ Origin: 'https://evil.example', 'X-Lang': 'de' });
    expect(((await r.json()) as any).error).toMatch(/Sicherheit blockiert/);
  });
});

describe('floods and abuse', () => {
  it('limits writes per address, then lets the address back in later and treats other addresses separately', async () => {
    const ip = '203.0.113.50';
    const put = () => app.request('/api/maps', { method: 'POST', headers: { 'X-Forwarded-For': ip, 'Content-Type': 'application/json' }, body: '{}' });
    for (let i = 0; i < security.LIMITS.write; i++) expect((await put()).status).not.toBe(429);
    const blocked = await put();
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(((await blocked.json()) as any).error).toMatch(/Too many requests/);
    const other = await app.request('/api/maps', { method: 'POST', headers: { 'X-Forwarded-For': '203.0.113.51', 'Content-Type': 'application/json' }, body: '{}' });
    expect(other.status).not.toBe(429);
  });

  it('limits login attempts hard', async () => {
    const ip = '203.0.113.60';
    for (let i = 0; i < security.LIMITS.auth; i++) expect((await app.request('/api/auth/callback?code=a&state=b', { headers: { 'X-Forwarded-For': ip } })).status).toBe(400);
    expect((await app.request('/api/auth/callback?code=a&state=b', { headers: { 'X-Forwarded-For': ip } })).status).toBe(429);
  });

  it('limits one account across many addresses', async () => {
    const token = sessions.createSession('busy-user');
    let blockedAt = 0;
    for (let i = 1; i <= security.LIMITS.userWrite + 5 && !blockedAt; i++) {
      const r = await app.request('/api/maps', { method: 'POST', headers: { 'X-Forwarded-For': `203.0.113.${100 + (i % 100)}, 10.0.0.1`.split(', ')[0], 'Content-Type': 'application/json', cookie: cookie(token) }, body: JSON.stringify({ title: `m${i}`, start }) });
      if (r.status === 429) blockedAt = i;
    }
    expect(blockedAt).toBeGreaterThan(0);
    expect(blockedAt).toBeLessThanOrEqual(security.LIMITS.userWrite + 1);
  });

  it('cannot be fooled by a forged X-Forwarded-For: only the entry added by our own proxy counts', async () => {
    const real = '203.0.113.77';
    let blocked = false;
    for (let i = 0; i < security.LIMITS.write + 2; i++) {
      const r = await app.request('/api/maps', { method: 'POST', headers: { 'X-Forwarded-For': `10.${i}.0.1, ${real}`, 'Content-Type': 'application/json' }, body: '{}' });
      if (r.status === 429) blocked = true;
    }
    expect(blocked).toBe(true);                                       // the made-up left-hand entries did not give a fresh allowance
  });

  it('ignores X-Forwarded-For entirely when no proxy is trusted', async () => {
    vi.stubEnv('TRUST_PROXY', '0');
    let blocked = false;
    for (let i = 0; i < security.LIMITS.write + 2; i++) {
      const r = await app.request('/api/maps', { method: 'POST', headers: { 'X-Forwarded-For': `10.0.${i}.1`, 'Content-Type': 'application/json' }, body: '{}' });
      if (r.status === 429) blocked = true;
    }
    expect(blocked).toBe(true);                                       // all counted as one address, however the header changes
  });

  it('refuses oversized bodies', async () => {
    const token = sessions.createSession('big-user');
    const big = await app.request('/api/maps', { method: 'POST', headers: headers({ cookie: cookie(token), 'Content-Length': String(70 * 1024) }), body: JSON.stringify({ title: 'x'.repeat(70 * 1024), start }) });
    expect(big.status).toBe(413);
    expect(((await big.json()) as any).error).toMatch(/too large/);
  });

  it('caps public campaigns per person before anything is sent to Wikidata', async () => {
    const token = sessions.createSession('collector');
    for (let i = 0; i < 25; i++) {
      const c: Campaign = { slug: `collector-${i}`, title: `C${i}`, description: '', sparql: 'SELECT ?item WHERE { ?item wdt:P31 wd:Q39614 } LIMIT 5', props: ['P18'], start };
      dbm.saveCampaign(c, 'collector');
    }
    const r = await app.request('/api/campaigns/collector-new?create=1', { method: 'PUT', headers: headers({ cookie: cookie(token) }), body: JSON.stringify({ title: 'one more', description: '', sparql: 'SELECT ?item WHERE { ?item wdt:P31 wd:Q39614 } LIMIT 5', props: ['P18'], start }) });
    expect(r.status).toBe(422);
    expect(((await r.json()) as any).error).toMatch(/at most 25 campaigns/);
  });
});

describe('queries sent to Wikidata', () => {
  it('may not load data from elsewhere with FROM', () => {
    expect(checkUserQuery('SELECT ?item FROM <http://example.org/data> WHERE { ?item wdt:P31 wd:Q39614 } LIMIT 5').ok).toBe(false);
    expect(checkUserQuery('SELECT ?item FROM NAMED <http://example.org/data> WHERE { ?item wdt:P31 wd:Q39614 } LIMIT 5').ok).toBe(false);
    expect(checkUserQuery('SELECT ?item FROM <http://example.org/data> WHERE { ?item wdt:P31 wd:Q39614 } LIMIT 5', 'es').problems[0]).toMatch(/FROM/);
  });

  it('may not call a service chosen by a variable', () => {
    expect(checkUserQuery('SELECT ?item WHERE { BIND(<https://example.org/x> AS ?s) SERVICE ?s { ?item ?p ?o } } LIMIT 5').ok).toBe(false);
  });
});

describe('error handling and caching', () => {
  it('a server fault shows the visitor nothing about the inside', async () => {
    dbm.sqlite.prepare('INSERT INTO campaigns (slug, owner, json, created) VALUES (?,?,?,?)').run('broken-row', 'x', '{not json', Date.now());
    const r = await app.request('/api/campaigns/broken-row', { headers: headers() });
    expect(r.status).toBe(500);
    const text = await r.text();
    expect(JSON.parse(text).error).toMatch(/went wrong on our side/);
    expect(text).not.toMatch(/SyntaxError|JSON|at |\.ts|node_modules/);
  });

  it('unknown API paths answer with JSON', async () => {
    const r = await app.request('/api/does-not-exist', { headers: headers() });
    expect(r.status).toBe(404);
    expect(((await r.json()) as any).error).toBeTruthy();
  });

  const seed = (slug: string, owner: string, visibility?: 'private') => {
    const c: Campaign = { slug, title: slug, description: '', sparql: visibility ? '' : 'SELECT ?item WHERE { ?item wdt:P31 wd:Q1 } LIMIT 5', props: ['P18'], start, ...(visibility ? { visibility, items: [] } : {}) };
    dbm.saveCampaign(c, owner);
    cache.storeResult(c, [{ qid: 'Q1', label: 'One', lat: 1, lon: 2, have: {} }, { qid: 'Q2', label: 'Two', lat: 3, lon: 4, have: { P18: 'A.jpg' } }]);
    return c;
  };

  it('public item lists can be cached briefly and revalidated; the body is the stored list', async () => {
    seed('pub-list', 'owner-a');
    const first = await app.request('/api/campaigns/pub-list/items', { headers: headers() });
    expect(first.status).toBe(200);
    const etag = first.headers.get('etag')!;
    expect(etag).toMatch(/^W\//);
    expect(first.headers.get('cache-control')).toMatch(/^public, max-age=\d+/);
    expect(first.headers.get('vary')).toContain('X-Lang');
    const body = await first.json() as any;
    expect(body.items.map((i: any) => i.qid)).toEqual(['Q1', 'Q2']);
    expect(body).toMatchObject({ stale: false, error: null });
    const again = await app.request('/api/campaigns/pub-list/items', { headers: headers({ 'If-None-Match': etag }) });
    expect(again.status).toBe(304);
    expect(await again.text()).toBe('');
  });

  it('sends big lists compressed, from a cache, and the compressed answer decodes to exactly the same list', async () => {
    const { gunzipSync } = await import('node:zlib');
    seed('gz-list', 'owner-gz');
    const plain = await app.request('/api/campaigns/gz-list/items', { headers: headers() });
    const wanted = await plain.json();
    const asked = () => app.request('/api/campaigns/gz-list/items', { headers: headers({ 'Accept-Encoding': 'gzip' }) });
    const first = await asked();
    expect(first.headers.get('content-encoding')).toBe('gzip');
    expect(first.headers.get('content-type')).toMatch(/json/);
    const bytes = Buffer.from(await first.arrayBuffer());
    expect(JSON.parse(gunzipSync(bytes).toString())).toEqual(wanted);
    const second = Buffer.from(await (await asked()).arrayBuffer());
    expect(second.equals(bytes)).toBe(true);                         // the second answer is the very same cached bytes
  });

  it('a different language gets its own error text, never someone else\'s cached answer', async () => {
    seed('lang-list', 'owner-l');
    const a = await app.request('/api/campaigns/lang-list/items', { headers: headers({ 'Accept-Encoding': 'gzip', 'X-Lang': 'de' }) });
    expect(a.headers.get('vary')).toContain('X-Lang');
  });

  it('private item lists are never cached', async () => {
    seed('m-private01', 'owner-b', 'private');
    const token = sessions.createSession('owner-b');
    const r = await app.request('/api/campaigns/m-private01/items', { headers: headers({ cookie: cookie(token) }) });
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    const stranger = await app.request('/api/campaigns/m-private01/items', { headers: headers() });
    expect(stranger.status).toBe(404);
  });
});

describe('the Host header', () => {
  it('in production only our own address and localhost are answered', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      const ask = (host: string) => app.request('/api/me', { headers: headers({ Host: host }) });
      expect((await ask('evil.example')).status).toBe(421);
      expect((await ask('localhost:8787')).status).toBe(200);            // health checks
      expect((await ask('localhost:5173')).status).toBe(200);            // BASE_URL's own host
      vi.stubEnv('ALLOWED_HOSTS', 'extra.example.org');
      expect((await ask('extra.example.org')).status).toBe(200);
    } finally { vi.stubEnv('NODE_ENV', 'test'); vi.stubEnv('ALLOWED_HOSTS', ''); }
  });

  it('is not enforced in development', async () => {
    expect((await app.request('/api/me', { headers: headers({ Host: '192.168.1.56:5173' }) })).status).toBe(200);
  });
});
