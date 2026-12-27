import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'gapmap-admin-'));
let app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
let makeSession: (user: string) => string;
let SESSION_COOKIE: string;
let abuse: typeof import('../../server/abuse');
let admin: typeof import('../../server/admin');
let saveCampaign: (c: any, user: string) => unknown;

beforeAll(async () => {
  vi.stubEnv('GAPMAP_DB', join(dir, 'test.db'));
  vi.stubEnv('SESSION_SECRET', 'test-secret');
  vi.stubEnv('DEV_LOGIN', '');
  vi.stubEnv('ADMIN_USERS', 'Boss_User, Other Op');
  vi.stubEnv('CONTACT_URL', 'https://example.org/contact');
  vi.stubEnv('BASE_URL', 'http://localhost:5173');
  vi.stubEnv('TRUST_PROXY', '1');
  ({ app } = await import('../../server/app'));
  ({ createSession: makeSession } = await import('../../server/sessions'));
  ({ SESSION_COOKIE } = await import('../../server/auth'));
  abuse = await import('../../server/abuse');
  admin = await import('../../server/admin');
  ({ saveCampaign } = await import('../../server/db'));
  const { LIMITS } = await import('../../server/security');
  Object.assign(LIMITS, { read: 1e9, write: 1e9, auth: 1e9, expensive: 1e9, userWrite: 1e9 });
});
afterAll(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

const sessions = new Map<string, string>();
const call = async (method: string, path: string, user: string | null, body?: unknown) => {
  if (user && !sessions.has(user)) sessions.set(user, makeSession(user));
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.9', ...(user ? { cookie: `${SESSION_COOKIE}=${sessions.get(user)}` } : {}) };
  const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text, res };
};
const ROUTES = ['/api/admin/summary', '/api/admin/uploads', '/api/admin/links', '/api/admin/accounts', '/api/admin/export/uploads.csv', '/api/admin/export/links.csv'];

describe('the admin area is for the named operators only', () => {
  it('answers "not found" to nobody, to a normal account, and lets an operator in (spelling of the name does not matter)', async () => {
    for (const path of ROUTES) {
      expect((await call('GET', path, null)).status, `anonymous ${path}`).toBe(404);
      expect((await call('GET', path, 'alice')).status, `alice ${path}`).toBe(404);
      expect((await call('GET', path, 'Boss User')).status, `operator ${path}`).toBe(200);
    }
    expect((await call('POST', '/api/admin/block', 'alice', { user: 'bob', blocked: true })).status).toBe(404);
    expect((await call('POST', '/api/admin/block', null, { user: 'bob', blocked: true })).status).toBe(404);
  });

  it('shows the operator flag in /api/me to operators only', async () => {
    expect((await call('GET', '/api/me', 'Boss User')).json.admin).toBe(true);
    expect((await call('GET', '/api/me', 'alice')).json.admin).toBeUndefined();
    expect((await call('GET', '/api/me', null)).json.admin).toBeUndefined();
  });
});

describe('the numbers', () => {
  it('counts active accounts, campaign views, uploads and linked photos per day', async () => {
    await call('GET', '/api/me', 'carol');
    await call('GET', '/api/me', 'carol');                                  // the same account on the same day counts once
    saveCampaign({ slug: 'counted-one', title: 'x', description: '', sparql: 'x', props: ['P18'], start: { lat: 1, lon: 1, zoom: 5 }, items: [] }, 'carol');
    await call('GET', '/api/campaigns/counted-one', null);
    await call('GET', '/api/campaigns/counted-one', null);
    await call('GET', '/api/campaigns/nothing-here', null);                 // a missing campaign is not counted
    abuse.recordUpload('Carol', 'hash1', 'Photo one.jpg', 'Q1');
    admin.recordLink('Carol', 'Q2', 'Photo two.jpg', true);

    const s = (await call('GET', '/api/admin/summary?days=7', 'Boss User')).json;
    const today = s.days[s.days.length - 1];
    expect(s.days).toHaveLength(7);
    expect(today).toMatchObject({ active: 3, views: 2, uploads: 1, links: 1 });      // alice (earlier test), the operator and carol
    expect(s.totals).toMatchObject({ uploads: 1, links: 1, uploads24h: 1, campaigns: 1 });

    expect((await call('GET', '/api/admin/uploads', 'Boss User')).json).toMatchObject([{ user: 'carol', filename: 'Photo one.jpg', qid: 'Q1' }]);
    expect((await call('GET', '/api/admin/links', 'Boss User')).json).toMatchObject([{ user: 'carol', filename: 'Photo two.jpg', qid: 'Q2', existing: 1 }]);
    expect((await call('GET', '/api/admin/uploads?user=Dave', 'Boss User')).json).toEqual([]);
    expect((await call('GET', '/api/admin/accounts', 'Boss User')).json.find((a: any) => a.user === 'carol')).toMatchObject({ uploads: 1, links: 1, campaigns: 1, blocked: false });
  });

  it('counts app opens as daily totals by kind of page and device, ignoring unknown pages and robots', async () => {
    const open = (page: string | null, agent: string) => app.request('/api/me', { headers: { 'user-agent': agent, ...(page ? { 'x-page': page } : {}) } });
    await open('map', 'Mozilla/5.0 (Android 16; Mobile)');
    await open('map', 'Mozilla/5.0 (X11; Linux x86_64)');
    await open('about', 'Mozilla/5.0 (X11; Linux x86_64)');
    await open('map', 'Googlebot/2.1');
    await open('<script>', 'Mozilla/5.0');
    await open(null, 'curl/8');                                              // health checks send no page
    const s = (await call('GET', '/api/admin/summary?days=7', 'Boss User')).json;
    expect(s.days[s.days.length - 1].visits).toBe(3);
    expect(s.pages).toEqual([{ page: 'map', n: 2, phones: 1 }, { page: 'about', n: 1, phones: 0 }]);
  });

  it('counts which website a visit came from, by name only, and ignores anything that is not a plain website name', async () => {
    const open = (ref: string | null, o: { page?: string | null; agent?: string } = {}) => app.request('/api/me', { headers: { 'user-agent': o.agent ?? 'Mozilla/5.0', ...(o.page === null ? {} : { 'x-page': o.page ?? 'map' }), ...(ref ? { 'x-ref': ref } : {}) } });
    await open('github.com'); await open('www.GitHub.com'); await open('en.wikipedia.org');
    await open('127.0.0.1'); await open('localhost'); await open('github.com/some/path?x=1'); await open('evil<script>.com'); await open('a'.repeat(120) + '.com');
    await open('news.example.org', { agent: 'Googlebot/2.1' });             // a robot is not counted
    await open('news.example.org', { page: null });                          // nor a request that is not an app opening
    const s = (await call('GET', '/api/admin/summary?days=7', 'Boss User')).json;
    expect(s.referrers).toEqual([{ host: 'github.com', n: 2 }, { host: 'en.wikipedia.org', n: 1 }]);
    expect((await call('GET', '/api/admin/summary', 'alice')).status).toBe(404);
  });

  it('keeps at most 200 different website names a day', async () => {
    for (let i = 0; i < 205; i++) await app.request('/api/me', { headers: { 'user-agent': 'Mozilla/5.0', 'x-page': 'map', 'x-ref': `site${i}.example.net` } });
    const { sqlite } = await import('../../server/db');
    expect((sqlite.prepare('SELECT COUNT(*) AS n FROM referrers').get() as { n: number }).n).toBe(200);
    await app.request('/api/me', { headers: { 'user-agent': 'Mozilla/5.0', 'x-page': 'map', 'x-ref': 'github.com' } });      // a name that is already there still counts
    expect((await call('GET', '/api/admin/summary?days=7', 'Boss User')).json.referrers[0]).toEqual({ host: 'github.com', n: 3 });
  });

  it('exports CSV, and keeps a spreadsheet from running a file name as a formula', async () => {
    abuse.recordUpload('Eve', 'hash2', '=HYPERLINK("http://evil").jpg', 'Q3');
    const r = await call('GET', '/api/admin/export/uploads.csv', 'Boss User');
    expect(r.res.headers.get('content-type')).toContain('text/csv');
    expect(r.text.split('\n')[0]).toBe('time,account,file,item');
    expect(r.text).toContain(`"'=HYPERLINK(""http://evil"").jpg"`);
    expect(r.text).not.toMatch(/,=HYPERLINK/);
  });
});

describe('blocking', () => {
  it('stops an account at once, and lifts it again', async () => {
    expect((await call('POST', '/api/maps', 'mallory', { title: 'a map', start: { lat: 1, lon: 1, zoom: 5 } })).status).toBe(200);
    const b = await call('POST', '/api/admin/block', 'Boss User', { user: 'Mallory', blocked: true });
    expect(b.json).toMatchObject({ user: 'mallory', blocked: true });
    const refused = await call('POST', '/api/maps', 'mallory', { title: 'another', start: { lat: 1, lon: 1, zoom: 5 } });
    expect(refused.status).toBe(403);
    expect((await call('GET', '/api/admin/accounts', 'Boss User')).json.find((a: any) => a.user === 'mallory').blocked).toBe(true);
    await call('POST', '/api/admin/block', 'Boss User', { user: 'mallory', blocked: false });
    expect((await call('POST', '/api/maps', 'mallory', { title: 'third', start: { lat: 1, lon: 1, zoom: 5 } })).status).toBe(200);
  });

  it('does not let an operator be blocked, and refuses nonsense', async () => {
    expect((await call('POST', '/api/admin/block', 'Boss User', { user: 'Other_Op', blocked: true })).status).toBe(400);
    expect((await call('POST', '/api/admin/block', 'Boss User', { user: '', blocked: true })).status).toBe(400);
    expect((await call('POST', '/api/admin/block', 'Boss User', { user: 'x', blocked: 'yes' })).status).toBe(400);
  });
});
