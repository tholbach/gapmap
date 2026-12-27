import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'gapmap-tokens-'));
const DBFILE = join(dir, 'tokens.db');
const KEY = Buffer.alloc(32, 7).toString('base64');
const SECRET = 'a-test-secret-that-is-long-enough-for-anyone';
const ACCESS = 'ACCESS-TOKEN-never-leaks-0123456789abcdef';
const REFRESH = 'REFRESH-TOKEN-never-leaks-0123456789abcdef';
let tokens: typeof import('../../server/tokens');
let sessions: typeof import('../../server/sessions');
let db: typeof import('../../server/db').sqlite;
let app: { request: (path: string, init?: RequestInit, env?: unknown) => Response | Promise<Response> };
let security: typeof import('../../server/security');

beforeAll(async () => {
  vi.stubEnv('GAPMAP_DB', DBFILE);
  vi.stubEnv('SESSION_SECRET', SECRET);
  vi.stubEnv('BASE_URL', 'http://localhost:5173');
  vi.stubEnv('TRUST_PROXY', '1');
  vi.stubEnv('WM_CLIENT_ID', 'client-id-1');
  vi.stubEnv('WM_CLIENT_SECRET', 'client-secret-1');
  tokens = await import('../../server/tokens');
  sessions = await import('../../server/sessions');
  ({ sqlite: db } = await import('../../server/db'));
  ({ app } = await import('../../server/app'));
  security = await import('../../server/security');
});
beforeEach(() => { vi.stubEnv('TOKEN_KEY', KEY); vi.stubEnv('WM_ACCESS_TOKEN', ''); db.exec('DELETE FROM wm_tokens; DELETE FROM sessions'); security.resetRateLimits(); });
afterEach(() => { vi.unstubAllGlobals(); });
afterAll(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

const answer = (over: object = {}) => ({ access_token: ACCESS, refresh_token: REFRESH, expires_in: 14400, ...over });
const rawBlob = (user: string) => (db.prepare('SELECT blob FROM wm_tokens WHERE user = ?').get(user) as { blob: string } | undefined)?.blob;

describe('stored Wikimedia access', () => {
  it('keeps the tokens encrypted, so the database file never contains them in the clear', async () => {
    expect(tokens.saveTokens('Anna', answer())).toBe(true);
    expect(rawBlob('Anna')).toMatch(/^v1\./);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const file = readFileSync(DBFILE).toString('latin1');
    expect(file).not.toContain(ACCESS);
    expect(file).not.toContain(REFRESH);
    expect(await tokens.accessTokenFor('Anna')).toBe(ACCESS);
  });

  it('stores nothing and offers nothing without a TOKEN_KEY', async () => {
    vi.stubEnv('TOKEN_KEY', '');
    expect(tokens.saveTokens('Anna', answer())).toBe(false);
    expect(rawBlob('Anna')).toBeUndefined();
    expect(tokens.hasTokens('Anna')).toBe(false);
    expect(await tokens.accessTokenFor('Anna')).toBeNull();
  });

  it('refuses a broken TOKEN_KEY loudly', () => {
    vi.stubEnv('TOKEN_KEY', 'too-short');
    expect(() => tokens.saveTokens('Anna', answer())).toThrow(/32 random bytes/);
  });

  it('accepts the key as hex as well', async () => {
    vi.stubEnv('TOKEN_KEY', '07'.repeat(32));
    tokens.saveTokens('Anna', answer());
    vi.stubEnv('TOKEN_KEY', KEY);                                    // the same 32 bytes in base64
    expect(await tokens.accessTokenFor('Anna')).toBe(ACCESS);
  });

  it('cannot be read with another key, or after being tampered with', async () => {
    tokens.saveTokens('Anna', answer());
    vi.stubEnv('TOKEN_KEY', Buffer.alloc(32, 9).toString('base64'));
    expect(await tokens.accessTokenFor('Anna')).toBeNull();
    vi.stubEnv('TOKEN_KEY', KEY);
    const blob = rawBlob('Anna')!;
    // Change a character in the middle: the last ones may hold only padding bits, and then the bytes stay the same.
    const mid = Math.floor(blob.length / 2);
    const flipped = blob.slice(0, mid) + (blob[mid] === 'A' ? 'B' : 'A') + blob.slice(mid + 1);
    db.prepare('UPDATE wm_tokens SET blob = ? WHERE user = ?').run(flipped, 'Anna');
    expect(await tokens.accessTokenFor('Anna')).toBeNull();
  });

  it('a record copied to another account is worthless there', async () => {
    tokens.saveTokens('Anna', answer());
    db.prepare('INSERT INTO wm_tokens (user, blob, updated) VALUES (?, ?, ?)').run('Ben', rawBlob('Anna')!, Date.now());
    expect(await tokens.accessTokenFor('Ben')).toBeNull();
    expect(await tokens.accessTokenFor('Anna')).toBe(ACCESS);
  });

  it('ignores answers without a usable access token', () => {
    expect(tokens.saveTokens('Anna', { access_token: 12 })).toBe(false);
    expect(tokens.saveTokens('Anna', {})).toBe(false);
    expect(rawBlob('Anna')).toBeUndefined();
  });
});

describe('renewing', () => {
  const tokenCall = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.map(c => ({ url: String(c[0]), body: new URLSearchParams(String((c[1] as RequestInit).body)) }));

  it('renews an expiring token with the refresh token and keeps the new pair (a renewal replaces the refresh token)', async () => {
    const now = Date.now();
    tokens.saveTokens('Anna', answer({ expires_in: 30 }), now - 10_000);           // runs out in 20 seconds: within the renewal margin
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ access_token: 'NEW-ACCESS', refresh_token: 'NEW-REFRESH', expires_in: 14400 }) }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await tokens.accessTokenFor('Anna', now)).toBe('NEW-ACCESS');
    const [call] = tokenCall(fetchMock);
    expect(call.url).toBe('https://meta.wikimedia.org/w/rest.php/oauth2/access_token');
    expect(Object.fromEntries(call.body)).toEqual({ grant_type: 'refresh_token', refresh_token: REFRESH, client_id: 'client-id-1', client_secret: 'client-secret-1' });
    expect(await tokens.accessTokenFor('Anna', now + 1000)).toBe('NEW-ACCESS');       // valid now, no second call
    expect(fetchMock).toHaveBeenCalledTimes(1);
    tokens.saveTokens('Anna', { access_token: 'x', refresh_token: 'NEW-REFRESH', expires_in: 1 }, now - 10_000);
    await tokens.accessTokenFor('Anna', now);
    expect(tokenCall(fetchMock)[1].body.get('refresh_token')).toBe('NEW-REFRESH');
  });

  it('two uploads at once share one renewal', async () => {
    const now = Date.now();
    tokens.saveTokens('Anna', answer({ expires_in: 1 }), now - 10_000);
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const fetchMock = vi.fn(async () => { await gate; return { ok: true, status: 200, json: async () => ({ access_token: 'ONE', refresh_token: 'R2', expires_in: 14400 }) }; });
    vi.stubGlobal('fetch', fetchMock);
    const both = Promise.all([tokens.accessTokenFor('Anna', now), tokens.accessTokenFor('Anna', now)]);
    release();
    expect(await both).toEqual(['ONE', 'ONE']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('drops the stored access when Wikimedia refuses the renewal for good, and keeps it when only the network failed', async () => {
    const now = Date.now();
    tokens.saveTokens('Anna', answer({ expires_in: 1 }), now - 10_000);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect(await tokens.accessTokenFor('Anna', now)).toBeNull();
    expect(tokens.hasTokens('Anna')).toBe(true);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })));
    expect(await tokens.accessTokenFor('Anna', now)).toBeNull();
    expect(tokens.hasTokens('Anna')).toBe(true);                                    // a server error may pass
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 400, json: async () => ({ error: 'invalid_grant' }) })));
    expect(await tokens.accessTokenFor('Anna', now)).toBeNull();
    expect(tokens.hasTokens('Anna')).toBe(false);                                   // revoked: log in again
  });

  it('an expired token without a refresh token is dropped', async () => {
    const now = Date.now();
    tokens.saveTokens('Anna', { access_token: ACCESS, expires_in: 1 }, now - 10_000);
    expect(await tokens.accessTokenFor('Anna', now)).toBeNull();
    expect(tokens.hasTokens('Anna')).toBe(false);
  });
});

describe('the access goes when the last login goes', () => {
  it('stays while another device is logged in, goes with the last one', () => {
    const a = sessions.createSession('Anna'), b = sessions.createSession('Anna');
    tokens.saveTokens('Anna', answer());
    sessions.destroySession(a);
    expect(tokens.hasTokens('Anna')).toBe(true);
    sessions.destroySession(b);
    expect(tokens.hasTokens('Anna')).toBe(false);
  });

  it('is removed by revoking one person or everybody', () => {
    sessions.createSession('Anna'); sessions.createSession('Ben');
    tokens.saveTokens('Anna', answer()); tokens.saveTokens('Ben', answer());
    sessions.destroyUserSessions('Anna');
    expect(tokens.hasTokens('Anna')).toBe(false);
    expect(tokens.hasTokens('Ben')).toBe(true);
    sessions.destroyAllSessions();
    expect(tokens.hasTokens('Ben')).toBe(false);
  });

  it('a new login does not delete the tokens it just stored', () => {
    const old = sessions.createSession('Anna');
    sessions.destroySession(old);
    sessions.createSession('Anna');
    tokens.saveTokens('Anna', answer());
    expect(tokens.hasTokens('Anna')).toBe(true);
  });
});

describe('the Wikimedia login', () => {
  const sign = (v: string) => { const p = Buffer.from(v).toString('base64url'); return `${p}.${createHmac('sha256', SECRET).update(p).digest('base64url')}`; };
  const login = (user: string, tokenAnswer: object = answer()) => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => String(url).endsWith('/access_token')
      ? { ok: true, status: 200, json: async () => tokenAnswer }
      : { ok: true, status: 200, json: async () => ({ username: user }) }));
    return app.request('/api/auth/callback?code=abc&state=right', { headers: { 'X-Forwarded-For': '203.0.113.9', cookie: `gm_pkce=${sign(JSON.stringify({ verifier: 'v', state: 'right' }))}` } });
  };

  it('stores the tokens, offers uploads, and never shows a token to the browser', async () => {
    const r = await login('Anna');
    expect(r.status).toBe(302);
    expect(tokens.hasTokens('Anna')).toBe(true);
    const cookie = r.headers.get('set-cookie')!;
    expect(cookie).not.toContain(ACCESS);
    const session = /gm_session=([^;]+)/.exec(cookie)![1];
    const me = await app.request('/api/me', { headers: { 'X-Forwarded-For': '203.0.113.9', cookie: `gm_session=${session}` } });
    const body = await me.text();
    expect(JSON.parse(body)).toMatchObject({ user: 'Anna', canUpload: true });
    expect(body).not.toContain(ACCESS);
    expect(body).not.toContain(REFRESH);
  });

  it('still logs in without a TOKEN_KEY, but offers no upload', async () => {
    vi.stubEnv('TOKEN_KEY', '');
    const r = await login('Anna');
    expect(r.status).toBe(302);
    const session = /gm_session=([^;]+)/.exec(r.headers.get('set-cookie')!)![1];
    const me = await app.request('/api/me', { headers: { 'X-Forwarded-For': '203.0.113.9', cookie: `gm_session=${session}` } });
    expect(await me.json()).toMatchObject({ user: 'Anna', canUpload: false });
  });

  it('logging out removes the stored access', async () => {
    const r = await login('Anna');
    const session = /gm_session=([^;]+)/.exec(r.headers.get('set-cookie')!)![1];
    expect(tokens.hasTokens('Anna')).toBe(true);
    const out = await app.request('/api/auth/logout', { method: 'POST', headers: { 'X-Forwarded-For': '203.0.113.9', cookie: `gm_session=${session}`, Origin: 'http://localhost:5173' } });
    expect(out.status).toBe(200);
    expect(tokens.hasTokens('Anna')).toBe(false);
  });
});
