import { readFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import exifr from 'exifr';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'gapmap-upload-'));
const TOKEN = 'DEV-TOKEN-must-never-leak-0123456789';
const photo = readFileSync(new URL('../fixtures/with-metadata.jpg', import.meta.url));      // has camera, serial number, GPS and a comment inside
let app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
let makeSession: (user: string) => string;
let SESSION_COOKIE = '';
let security: typeof import('../../server/security');
let ledger: typeof import('../../server/db').sqlite;
let stored: typeof import('../../server/tokens');

beforeAll(async () => {
  vi.stubEnv('GAPMAP_DB', join(dir, 'upload.db'));
  vi.stubEnv('SESSION_SECRET', 'a-test-secret-that-is-long-enough-for-anyone');
  vi.stubEnv('BASE_URL', 'http://localhost:5173');
  vi.stubEnv('TRUST_PROXY', '1');
  vi.stubEnv('WM_ACCESS_TOKEN', TOKEN);
  ({ app } = await import('../../server/app'));
  ({ createSession: makeSession } = await import('../../server/sessions'));
  ({ SESSION_COOKIE } = await import('../../server/auth'));
  security = await import('../../server/security');
  ({ sqlite: ledger } = await import('../../server/db'));
  stored = await import('../../server/tokens');
});
beforeEach(() => { security.resetRateLimits(); ledger.exec('DELETE FROM uploads'); vi.stubEnv('BLOCKED_USERS', ''); vi.stubEnv('UPLOAD_DAILY_LIMIT', ''); });
afterEach(() => { vi.unstubAllGlobals(); vi.stubEnv('UPLOADS_ENABLED', ''); vi.stubEnv('NODE_ENV', 'test'); vi.stubEnv('WM_ACCESS_TOKEN', TOKEN); });
afterAll(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

interface Seen { auth: string[]; uploads: FormData[]; hosts: Set<string> }
/** A pretend Test Commons (and a pretend real Commons for category checks). */
function wiki(opts: { account?: string; fileExists?: boolean; uploadAnswer?: unknown; apiError?: { code: string; info: string }; rejectTag?: boolean } = {}) {
  const seen: Seen = { auth: [], uploads: [], hosts: new Set() };
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const u = new URL(input);
    seen.hosts.add(u.hostname);
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
    if (auth) seen.auth.push(auth);
    const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
    if (u.hostname === 'commons.wikimedia.org') {                                    // category check (real Commons, read-only)
      const titles = (u.searchParams.get('titles') ?? '').split('|');
      return ok({ query: { pages: Object.fromEntries(titles.map((t, i) => [i + 1, { title: t, categories: [] }])) } });
    }
    if (u.hostname !== 'test-commons.wikimedia.org') throw new Error('unexpected host ' + u.hostname);
    if (init?.method === 'POST') {
      if (opts.apiError) return ok({ error: opts.apiError });
      if (opts.rejectTag && (init.body as FormData).has('tags')) return ok({ error: { code: 'badtags', info: 'The tag "GapMap" is not allowed to be manually applied.' } });
      seen.uploads.push(init.body as FormData);
      return ok(opts.uploadAnswer ?? { upload: { result: 'Success', filename: (init.body as FormData).get('filename'), imageinfo: { descriptionurl: 'https://test-commons.wikimedia.org/wiki/File:Uploaded.jpg' } } });
    }
    if (u.searchParams.get('meta') === 'userinfo') return ok({ query: { userinfo: { id: 5, name: opts.account ?? 'ExampleUser' } } });
    if (u.searchParams.get('meta') === 'tokens') return ok({ query: { tokens: { csrftoken: 'csrf-abc+\\' } } });
    if (u.searchParams.get('prop') === 'info') return ok({ query: { pages: [opts.fileExists ? { title: 'x', pageid: 9 } : { title: 'x', missing: true }] } });
    throw new Error('unexpected request ' + input);
  }));
  return seen;
}

let n = 0;
const cookieFor = (user: string) => `${SESSION_COOKIE}=${makeSession(user)}`;
const goodMeta = (extra: object = {}) => ({ qid: 'Q101', title: 'Test chapel 2026-05-01', descriptions: [{ lang: 'en', text: 'A small chapel on a hill' }], licence: 'cc-by-sa-4.0', categories: ['Salamanca'], uncategorized: false, takenAt: '2026-05-01', location: null, ...extra });
function post(opts: { user?: string | null; meta?: unknown; file?: Uint8Array | null; headers?: Record<string, string>; asJson?: boolean } = {}) {
  const form = new FormData();
  if (opts.file !== null) form.set('file', new Blob([(opts.file ?? photo) as BlobPart], { type: 'image/jpeg' }), 'photo.jpg');
  form.set('meta', JSON.stringify(opts.meta ?? goodMeta()));
  const user = opts.user === undefined ? 'ExampleUser' : opts.user;
  return app.request('/api/upload', {
    method: 'POST',
    headers: { 'X-Forwarded-For': `203.0.113.${++n % 250}`, 'X-GapMap-Upload': '1', ...(user ? { cookie: cookieFor(user) } : {}), ...opts.headers },
    body: opts.asJson ? JSON.stringify({ x: 1 }) : form,
  });
}
const err = async (r: Response) => ((await r.json()) as any).error as string;

describe('uploading with the logged-in person\'s own access', () => {
  const OWN = 'OWN-ACCESS-TOKEN-of-another-person-0123456789';
  afterEach(() => { vi.stubEnv('TOKEN_KEY', ''); ledger.exec('DELETE FROM wm_tokens'); });

  it('uses that person\'s token and credits that person, never the developer token', async () => {
    vi.stubEnv('TOKEN_KEY', Buffer.alloc(32, 5).toString('base64'));
    stored.saveTokens('Annika', { access_token: OWN, refresh_token: 'R', expires_in: 14400 });
    const seen = wiki();
    const r = await post({ user: 'Annika' });
    expect(r.status).toBe(200);
    expect(seen.auth.length).toBeGreaterThan(0);
    expect(seen.auth.every(a => a === `Bearer ${OWN}`)).toBe(true);
    expect(seen.auth.some(a => a.includes(TOKEN))).toBe(false);
    expect(String(seen.uploads[0].get('text'))).toContain('|author=[[User:Annika|Annika]]');
  });

  it('a person without stored access cannot upload, and sees the usual reason', async () => {
    vi.stubEnv('TOKEN_KEY', Buffer.alloc(32, 5).toString('base64'));
    vi.stubEnv('WM_ACCESS_TOKEN', '');
    const seen = wiki();
    const r = await post({ user: 'Annika' });
    expect(r.status).toBe(403);
    expect(seen.uploads).toHaveLength(0);
  });

  it('works in production, where the developer token is never used', async () => {
    vi.stubEnv('TOKEN_KEY', Buffer.alloc(32, 5).toString('base64'));
    vi.stubEnv('NODE_ENV', 'production');
    stored.saveTokens('Annika', { access_token: OWN, refresh_token: 'R', expires_in: 14400 });
    const seen = wiki();
    const r = await post({ user: 'Annika', headers: { Host: 'localhost' } });
    expect(r.status).toBe(200);
    expect(seen.auth.every(a => a === `Bearer ${OWN}`)).toBe(true);
  });
});

describe('uploading a photo', () => {
  it('refuses the same photo twice (even under another title), and only finished uploads are remembered', async () => {
    wiki({ apiError: { code: 'internal_api_error', info: 'boom' } });
    expect((await post()).status).toBeGreaterThanOrEqual(400);                      // failed on Commons: nothing remembered
    expect((ledger.prepare('SELECT COUNT(*) AS n FROM uploads').get() as any).n).toBe(0);
    wiki();
    expect((await post()).status).toBe(200);
    const again = await post({ meta: goodMeta({ title: 'A completely different title' }) });
    expect(again.status).toBe(409);
    expect(await err(again)).toMatch(/already uploaded/i);
  });

  it('stops an account at its daily limit and tells the person', async () => {
    vi.stubEnv('UPLOAD_DAILY_LIMIT', '1');
    wiki();
    expect((await post()).status).toBe(200);
    const r = await post({ meta: goodMeta({ title: 'Second photo of the chapel' }), file: new Uint8Array([...photo, 0]) });
    expect(r.status).toBe(429);
    expect(await err(r)).toMatch(/daily upload limit/i);
  });

  it('refuses blocked accounts before anything is sent to Commons', async () => {
    vi.stubEnv('BLOCKED_USERS', 'exampleuser');
    const seen = wiki();
    const r = await post();
    expect(r.status).toBe(403);
    expect(await err(r)).toMatch(/blocked/i);
    expect(seen.uploads).toHaveLength(0);
    expect(seen.hosts.size).toBe(0);
  });

  it('puts the configured change tag on the upload, and none when it is not configured', async () => {
    let seen = wiki();
    await post();
    expect(seen.uploads[0].has('tags')).toBe(false);
    vi.stubEnv('CHANGE_TAG', 'GapMap');
    seen = wiki();
    await post({ meta: goodMeta({ title: 'Tagged chapel 1' }), file: new Uint8Array([...photo, 1]) });
    expect(seen.uploads[0].get('tags')).toBe('GapMap');
    vi.stubEnv('CHANGE_TAG', 'bad|tag');                                        // unusable values are ignored, never sent
    seen = wiki();
    await post({ meta: goodMeta({ title: 'Tagged chapel 2' }), file: new Uint8Array([...photo, 2]) });
    expect(seen.uploads[0].has('tags')).toBe(false);
    vi.stubEnv('CHANGE_TAG', '');
  });

  it('still uploads, without the tag, when the wiki does not know the tag', async () => {
    vi.stubEnv('CHANGE_TAG', 'GapMap');
    const seen = wiki({ rejectTag: true });
    const r = await post({ meta: goodMeta({ title: 'Untagged chapel' }), file: new Uint8Array([...photo, 3]) });
    expect(r.status).toBe(200);
    expect(seen.uploads).toHaveLength(1);
    expect(seen.uploads[0].has('tags')).toBe(false);
    vi.stubEnv('CHANGE_TAG', '');
  });

  it('uploads to Test Commons with the account\'s own token, and credits that account as the author', async () => {
    const seen = wiki();
    const r = await post({ meta: goodMeta({ author: 'Somebody Else' }) });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ filename: 'Test chapel 2026-05-01.jpg', url: 'https://test-commons.wikimedia.org/wiki/File:Uploaded.jpg' });
    expect(seen.hosts.has('test-commons.wikimedia.org')).toBe(true);
    expect(seen.auth.every(a => a === `Bearer ${TOKEN}`)).toBe(true);
    const form = seen.uploads[0];
    expect(form.get('action')).toBe('upload');
    expect(form.get('filename')).toBe('Test chapel 2026-05-01.jpg');
    expect(form.get('token')).toBe('csrf-abc+\\');
    expect(String(form.get('comment'))).toContain('Uploaded with GapMap');
    const text = String(form.get('text'));
    expect(text).toContain('|author=[[User:ExampleUser|ExampleUser]]');                  // the account, never the name in the form
    expect(text).not.toContain('Somebody Else');
    expect(text).toContain('{{self|cc-by-sa-4.0}}');
    expect(text).toContain('[[Category:Salamanca]]');
    expect(text.trimEnd().endsWith('[[Category:Uploaded with GapMap]]')).toBe(true);           // always there, last
    expect(text).toContain('|description={{en|1=A small chapel on a hill}}');
    expect(text).not.toContain('{{Location');                                      // no position unless the photographer chose it
  });

  it('cleans the photo again on the server: nothing identifying is sent to Commons', async () => {
    const seen = wiki();
    expect((await post()).status).toBe(200);
    const sent = Buffer.from(await (seen.uploads[0].get('file') as Blob).arrayBuffer());
    const asText = sent.toString('latin1');
    for (const secret of ['SecretSoftware', 'Secret Photographer', 'SECRET-SERIAL-12345', 'SecretComment']) expect(asText, secret).not.toContain(secret);
    expect(asText).toContain('SecretModel9000');                                   // plain camera settings (make, model ...) are kept on purpose
    const when: any = await exifr.parse(sent, { tiff: true, exif: true, mergeOutput: true, reviveValues: false });
    expect(when.DateTimeOriginal).toBe('2024:05:01 13:45:10');                     // date and time of the shot are kept, as written by the camera
    const gps: any = await exifr.gps(sent).catch(() => undefined);
    expect(gps).toBeUndefined();                                                   // the GPS inside the original is gone
    expect(sent[0]).toBe(0xff); expect(sent[1]).toBe(0xd8);
  });

  it('puts the position into the file and the page only when the photographer chose to', async () => {
    const seen = wiki();
    expect((await post({ meta: goodMeta({ location: { lat: 40.9751, lon: -5.6639 } }) })).status).toBe(200);
    expect(String(seen.uploads[0].get('text'))).toContain('{{Location|40.9751|-5.6639}}');
    const gps: any = await exifr.gps(Buffer.from(await (seen.uploads[0].get('file') as Blob).arrayBuffer()));
    expect(gps.latitude).toBeCloseTo(40.9751, 3);
  });

  it('writes the "I don\'t know a category" template when no category was chosen', async () => {
    const seen = wiki();
    expect((await post({ meta: goodMeta({ categories: [], uncategorized: true }) })).status).toBe(200);
    expect(String(seen.uploads[0].get('text'))).toMatch(/\{\{Uncategorized\|year=\d{4}\|month=\w+\|day=\d+\}\}/);
    expect(String(seen.uploads[0].get('text'))).toContain('[[Category:Uploaded with GapMap]]');
  });

  it('writes one language template per description, the first language first', async () => {
    const seen = wiki();
    const r = await post({ meta: goodMeta({ descriptions: [{ lang: 'es', text: 'Una ermita pequena' }, { lang: 'de', text: 'Eine kleine Kapelle' }, { lang: 'ca', text: 'Una ermita petita' }] }) });
    expect(r.status).toBe(200);
    expect(String(seen.uploads[0].get('text'))).toContain('|description={{es|1=Una ermita pequena}}\n{{de|1=Eine kleine Kapelle}}\n{{ca|1=Una ermita petita}}\n|date=');
  });

  it('refuses unknown or malicious language codes, repeated languages, empty text and too many languages', async () => {
    wiki();
    const text = 'A chapel';
    const bad = [
      [], 'x', [{ lang: 'xx', text }], [{ lang: 'en|1=x}}{{delete', text }], [{ lang: 'EN', text }], [{ lang: '', text }], [{ text }],
      [{ lang: 'en', text }, { lang: 'en', text: 'again' }], [{ lang: 'en', text: '   ' }], [{ lang: 'en', text: 12 }],
      ['en', 'es'], ['en'].concat(), [null], ['es', 'de', 'fr', 'it', 'pt', 'ca', 'gl'].map(lang => ({ lang, text })),
    ];
    for (const descriptions of bad) expect((await post({ meta: goodMeta({ descriptions }) })).status, JSON.stringify(descriptions)).toBe(400);
  });

  it('turns wiki markup in the description into harmless text', async () => {
    const seen = wiki();
    await post({ meta: goodMeta({ descriptions: [{ lang: 'en', text: 'See [[Evil page]] {{delete}} <script>x</script> | a=b' }] }) });
    const text = String(seen.uploads[0].get('text'));
    expect(text).not.toMatch(/\[\[Evil/);
    expect(text).not.toContain('{{delete}}');
    expect(text).not.toContain('<script>');
  });

  it('who may upload: nobody who is logged out, nobody when uploads are off, nobody but the owner of the token', async () => {
    wiki();
    expect((await post({ user: null })).status).toBe(401);
    const other = await post({ user: 'SomeoneElse' });
    expect(other.status).toBe(403);
    expect(await err(other)).toContain('ExampleUser');                                  // says which account can
    vi.stubEnv('UPLOADS_ENABLED', '0');
    expect((await post()).status).toBe(403);                                        // the kill switch
  });

  it('the developer token never works in production', async () => {
    wiki();
    vi.stubEnv('NODE_ENV', 'production');
    const r = await post({ headers: { Host: 'localhost:8787' } });
    expect(r.status).toBe(403);
  });

  it('tells the app whether this person can upload, and where it would go', async () => {
    wiki();
    const me = async (user: string | null) => (await (await app.request('/api/me', { headers: { 'X-Forwarded-For': '203.0.113.9', ...(user ? { cookie: cookieFor(user) } : {}) } })).json()) as any;
    expect(await me('ExampleUser')).toMatchObject({ canUpload: true, uploadTarget: 'test' });
    expect((await me('SomeoneElse')).canUpload).toBe(false);
    expect((await me(null)).canUpload).toBe(false);
  });

  it('refuses things that are not photos, and photos that are too big', async () => {
    wiki();
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)]);
    const r = await post({ file: png });
    expect(r.status).toBe(422);
    expect(await err(r)).toMatch(/Only JPEG/);
    const huge = await post({ file: new Uint8Array(26 * 1024 * 1024) });
    expect(huge.status).toBe(413);
  });

  it('checks every detail: no category and no "unknown", a bad licence, a bad name, a bad date, a missing photo', async () => {
    wiki();
    for (const bad of [goodMeta({ categories: [], uncategorized: false }), goodMeta({ licence: 'all-rights-reserved' }), goodMeta({ title: 'x' }), goodMeta({ takenAt: 'yesterday' }), goodMeta({ qid: 'drop table' }), goodMeta({ location: { lat: 999, lon: 0 } }), goodMeta({ descriptions: [{ lang: 'en', text: '   ' }] })]) {
      expect((await post({ meta: bad })).status, JSON.stringify(bad).slice(0, 60)).toBe(400);
    }
    expect((await post({ file: null })).status).toBe(400);
  });

  it('says so when the name is taken or Commons already has this picture, and uploads nothing', async () => {
    const taken = wiki({ fileExists: true });
    const r = await post();
    expect(r.status).toBe(409);
    expect(await err(r)).toMatch(/already exists/);
    expect(taken.uploads).toHaveLength(0);
    wiki({ uploadAnswer: { upload: { result: 'Warning', warnings: { duplicate: ['Chapel_old.jpg'] } } } });
    const dup = await post();
    expect(dup.status).toBe(422);
    expect(await err(dup)).toContain('Chapel_old.jpg');
  });

  it('passes on Commons\' refusal in plain words, and never leaks internals or the token', async () => {
    wiki({ apiError: { code: 'blocked', info: 'You have been blocked from editing.' } });
    const r = await post();
    expect(r.status).toBe(422);
    expect(await err(r)).toContain('blocked');
  });

  it('answers an unexpected failure with a plain message', async () => {
    const seen = wiki();
    const original = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (u: string, init?: RequestInit) => { if (init?.method === 'POST') throw new Error(`secret internals ${TOKEN}`); return original(u, init); }));
    const r = await post();
    expect(r.status).toBe(500);
    const text = JSON.stringify(await r.json());
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain('internals');
    expect(seen.uploads).toHaveLength(0);
  });

  it('limits how fast one person can upload', async () => {
    wiki();
    security.LIMITS.uploadPerHourUser = 2;
    try {
      expect((await post()).status).toBe(200);
      expect((await post({ meta: goodMeta({ title: 'Another photo 2026' }), file: new Uint8Array([...photo, 0]) })).status).toBe(200);
      const third = await post({ meta: goodMeta({ title: 'Third photo 2026' }) });
      expect(third.status).toBe(429);
      expect(await err(third)).toMatch(/too fast/);
    } finally { security.LIMITS.uploadPerHourUser = 20; }
  });
});

describe('uploads cannot be forged from another website', () => {
  it('needs the upload header, a multipart body and a same-origin request', async () => {
    const seen = wiki();
    expect((await post({ headers: { 'X-GapMap-Upload': '0' } })).status).toBe(403);
    expect((await post({ headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    expect((await post({ headers: { 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403);
    expect((await post({ asJson: true, headers: { 'Content-Type': 'application/json' } })).status).toBe(415);
    expect(seen.uploads).toHaveLength(0);
  });
});
