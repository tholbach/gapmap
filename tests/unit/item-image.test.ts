import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'gapmap-image-'));
const TOKEN = 'DEV-TOKEN-must-never-leak-0123456789';
let app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
let makeSession: (user: string) => string;
let SESSION_COOKIE = '';
let security: typeof import('../../server/security');

beforeAll(async () => {
  vi.stubEnv('GAPMAP_DB', join(dir, 'image.db'));
  vi.stubEnv('SESSION_SECRET', 'a-test-secret-that-is-long-enough-for-anyone');
  vi.stubEnv('BASE_URL', 'http://localhost:5173');
  vi.stubEnv('TRUST_PROXY', '1');
  vi.stubEnv('WM_ACCESS_TOKEN', TOKEN);
  ({ app } = await import('../../server/app'));
  ({ createSession: makeSession } = await import('../../server/sessions'));
  ({ SESSION_COOKIE } = await import('../../server/auth'));
  security = await import('../../server/security');
});
beforeEach(() => security.resetRateLimits());
afterEach(() => { vi.unstubAllGlobals(); vi.stubEnv('WIKIDATA_IMAGE_PROPERTY', ''); vi.stubEnv('NODE_ENV', 'test'); vi.stubEnv('WM_ACCESS_TOKEN', TOKEN); });
afterAll(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

/** Pretend Test Commons (who uploaded the file) and Test Wikidata (does the item have an image, what gets written). */
function wikis(o: { uploader?: string; fileMissing?: boolean; itemMissing?: boolean; hasImage?: boolean; apiError?: { code: string; info: string } } = {}) {
  const writes: URLSearchParams[] = [];
  const hosts = new Set<string>();
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const u = new URL(input);
    hosts.add(u.hostname);
    const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
    const q = u.searchParams;
    if (u.hostname === 'test-commons.wikimedia.org') {
      if (q.get('meta') === 'userinfo') return ok({ query: { userinfo: { id: 5, name: 'Tomukas' } } });
      if (q.get('prop') === 'imageinfo') return ok({ query: { pages: [o.fileMissing ? { title: 'File:x', missing: true } : { title: 'File:x', imageinfo: [{ user: o.uploader ?? 'Tomukas' }] }] } });
    }
    if (u.hostname === 'test.wikidata.org') {
      if (q.get('meta') === 'tokens') return ok({ query: { tokens: { csrftoken: 'csrf-wd+\\' } } });
      if (q.get('action') === 'wbgetentities') {
        const id = q.get('ids')!;
        return ok({ entities: { [id]: o.itemMissing ? { id, missing: '' } : { id, lastrevid: 77, claims: o.hasImage ? { P18: [{ id: 'x' }] } : {} } } });
      }
      if (init?.method === 'POST') {
        if (o.apiError) return ok({ error: o.apiError });
        writes.push(new URLSearchParams(String(init.body)));
        return ok({ success: 1 });
      }
    }
    throw new Error('unexpected request ' + input);
  }));
  return { writes, hosts };
}

let n = 0;
const post = (body: unknown, user: string | null = 'Tomukas', extra: Record<string, string> = {}) => app.request('/api/item-image', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `203.0.113.${++n % 250}`, ...extra, ...(user ? { cookie: `${SESSION_COOKIE}=${makeSession(user)}` } : {}) },
  body: JSON.stringify(body),
});
const good = { qid: 'Q101', filename: 'Test chapel 2026-05-01.jpg' };
const err = async (r: Response) => ((await r.json()) as any).error as string;

describe('setting the uploaded photo as the Wikidata image', () => {
  it('writes the image claim when the item has none, with the account\'s token, on Test Wikidata only', async () => {
    const w = wikis();
    const r = await post(good);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ status: 'set' });
    expect(w.writes).toHaveLength(1);
    const f = w.writes[0];
    expect(f.get('action')).toBe('wbcreateclaim');
    expect(f.get('entity')).toBe('Q101');
    expect(f.get('property')).toBe('P18');
    expect(f.get('value')).toBe('"Test chapel 2026-05-01.jpg"');          // a JSON string, no "File:" prefix
    expect(f.get('baserevid')).toBe('77');
    expect(f.get('token')).toBe('csrf-wd+\\');
    expect([...w.hosts].sort()).toEqual(['test-commons.wikimedia.org', 'test.wikidata.org']);
  });

  it('never overwrites an image the item already has', async () => {
    const w = wikis({ hasImage: true });
    const r = await post(good);
    expect(await r.json()).toEqual({ status: 'has' });
    expect(w.writes).toHaveLength(0);
  });

  it('uses the configured property id (Test Wikidata numbers its properties differently)', async () => {
    vi.stubEnv('WIKIDATA_IMAGE_PROPERTY', 'P245');
    const w = wikis();
    await post(good);
    expect(w.writes[0].get('property')).toBe('P245');
  });

  it('refuses files someone else uploaded, and files that do not exist', async () => {
    let w = wikis({ uploader: 'Somebody Else' });
    let r = await post(good);
    expect(r.status).toBe(422);
    expect(await err(r)).toContain('uploaded yourself');
    expect(w.writes).toHaveLength(0);
    w = wikis({ fileMissing: true });
    r = await post(good);
    expect(r.status).toBe(422);
    expect(await err(r)).toContain('not found');
    expect(w.writes).toHaveLength(0);
  });

  it('says so when the item does not exist on this wiki', async () => {
    const w = wikis({ itemMissing: true });
    const r = await post(good);
    expect(r.status).toBe(422);
    expect(await err(r)).toContain('Q101');
    expect(w.writes).toHaveLength(0);
  });

  it('passes a refusal from Wikidata on as a readable message', async () => {
    wikis({ apiError: { code: 'permissiondenied', info: 'not allowed' } });
    const r = await post(good);
    expect(r.status).toBe(422);
    expect(await err(r)).toContain('not allowed');
  });

  it('needs a login, the right account and valid input', async () => {
    wikis();
    expect((await post(good, null)).status).toBe(401);
    expect((await post(good, 'Somebody Else')).status).toBe(403);
    for (const bad of [{ qid: 'Q1; DROP', filename: 'a.jpg' }, { qid: 'Q101', filename: '' }, { qid: 'Q101', filename: 'File:a.jpg' }, { qid: 'Q101', filename: 'a|b.jpg' }, { qid: 'Q101', filename: 'x'.repeat(300) }, { qid: 5, filename: 'a.jpg' }]) {
      expect((await post(bad)).status, JSON.stringify(bad)).toBe(400);
    }
  });

  it('is off in production', async () => {
    wikis();
    vi.stubEnv('NODE_ENV', 'production');
    expect((await post(good, 'Tomukas', { Host: 'localhost' })).status).toBe(403);
  });
});
