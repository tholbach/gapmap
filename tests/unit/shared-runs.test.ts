import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Item } from '../../core/types';

const dir = mkdtempSync(join(tmpdir(), 'gapmap-runs-'));
let app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
let makeSession: (user: string) => string;
let SESSION_COOKIE = '';
let runs: typeof import('../../server/runs');

beforeAll(async () => {
  vi.stubEnv('GAPMAP_DB', join(dir, 'runs.db'));
  vi.stubEnv('SESSION_SECRET', 'a-test-secret-that-is-long-enough-for-anyone');
  vi.stubEnv('BASE_URL', 'http://localhost:5173');
  vi.stubEnv('TRUST_PROXY', '1');
  ({ app } = await import('../../server/app'));
  ({ createSession: makeSession } = await import('../../server/sessions'));
  ({ SESSION_COOKIE } = await import('../../server/auth'));
  runs = await import('../../server/runs');
  const { LIMITS } = await import('../../server/security');
  Object.assign(LIMITS, { read: 1e9, write: 1e9, auth: 1e9, expensive: 1e9, userWrite: 1e9 });
});
beforeEach(() => runs.forgetRuns());
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
afterAll(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

const item = (q: string): Item => ({ qid: q, label: q, lat: 1, lon: 2, have: {} });
const q = { sparql: 'SELECT ?item WHERE { ?item wdt:P31 wd:Q1 } LIMIT 5', props: ['P18'] };
const open = async <T,>(fn: () => Promise<T>) => fn();

describe('sharing one run of a query between test and save', () => {
  it('answers a repeat from the result of the first run, and does not ask Wikidata again', async () => {
    const run = vi.fn(async () => [item('Q1')]);
    const first = await runs.sharedRun(q, run, open);
    expect(first).toMatchObject({ how: 'ran' });
    const again = await runs.sharedRun({ ...q, props: ['P18'] }, run, open);
    expect(again).toMatchObject({ how: 'cache', items: [item('Q1')] });
    expect(run).toHaveBeenCalledTimes(1);
    await runs.sharedRun({ ...q, sparql: q.sparql + ' ' }, run, open);                  // spaces around do not matter ...
    expect(run).toHaveBeenCalledTimes(1);
    await runs.sharedRun({ ...q, sparql: q.sparql.replace('Q1', 'Q2') }, run, open);    // ... another query does
    expect(run).toHaveBeenCalledTimes(2);
    await runs.sharedRun({ ...q, props: ['P18', 'P3947'] }, run, open);                 // and so do other photo statements
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('lets a second request join a run that is still going', async () => {
    let finish!: (v: Item[]) => void;
    const run = vi.fn(() => new Promise<Item[]>(res => { finish = res; }));
    const a = runs.sharedRun(q, run, open);
    const b = runs.sharedRun(q, run, async () => { throw new Error('must not start a second run'); });
    finish([item('Q7')]);
    expect(await a).toMatchObject({ how: 'ran' });
    expect(await b).toMatchObject({ how: 'joined', items: [item('Q7')] });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('never keeps a failure, and forgets results after a while', async () => {
    const bad = vi.fn(async () => { throw new Error('too slow'); });
    await expect(runs.sharedRun(q, bad, open)).rejects.toThrow('too slow');
    const good = vi.fn(async () => [item('Q1')]);
    expect(await runs.sharedRun(q, good, open)).toMatchObject({ how: 'ran' });          // the next try runs again
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 16 * 60_000);
    expect(await runs.sharedRun(q, good, open)).toMatchObject({ how: 'ran' });
    expect(good).toHaveBeenCalledTimes(2);
  });

  it('passes the "busy" answer of the gate on', async () => {
    expect(await runs.sharedRun(q, async () => [], async () => 'busy' as const)).toBe('busy');
  });
});

const cookie = (u: string) => `${SESSION_COOKIE}=${makeSession(u)}`;
const send = (method: string, path: string, user: string, body: unknown) =>
  app.request(path, { method, headers: { cookie: cookie(user), 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.9' }, body: JSON.stringify(body) });
const campaign = (sparql = q.sparql, extra: object = {}) => ({ title: 'T', description: '', sparql, props: ['P18'], start: { lat: 1, lon: 2, zoom: 5 }, ...extra });

/** Wikidata: answers the queries (counting them), or fails the way a slow Wikidata does. */
function wikidata(mode: 'ok' | 'down') {
  const calls = { sparql: 0 };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const u = new URL(input);
    if (mode === 'down') throw new TypeError('fetch failed');
    const ok = (body: unknown) => ({ ok: true, status: 200, headers: new Headers(), json: async () => body });
    if (u.hostname === 'query.wikidata.org') {
      calls.sparql++;
      if (decodeURIComponent(u.search).includes('wdt:P18 ?v')) return ok({ results: { bindings: [] } });     // nobody has a photo yet
      return ok({ results: { bindings: [{ item: { value: 'http://www.wikidata.org/entity/Q11' }, coord: { value: 'Point(2 1)' } }] } });
    }
    return ok({ entities: { Q11: { labels: { en: { value: 'Eleven' } } } } });
  }));
  return calls;
}

describe('testing and saving a campaign query', () => {
  it('a test followed by a save of the same query asks Wikidata only once', async () => {
    const calls = wikidata('ok');
    const t = await send('POST', '/api/test', 'ann', { sparql: q.sparql, props: ['P18'] });
    expect(t.status).toBe(200);
    const after = calls.sparql;
    expect(after).toBeGreaterThan(0);
    const s = await send('PUT', '/api/campaigns/shared-one?create=1', 'ann', campaign());
    expect(s.status).toBe(200);                                                           // not "busy", although the test was seconds ago
    expect(calls.sparql).toBe(after);
  });

  it('says "busy" with a waiting time, so the editor can try again by itself', async () => {
    wikidata('ok');
    expect((await send('POST', '/api/test', 'bob', { sparql: q.sparql, props: ['P18'] })).status).toBe(200);
    const r = await send('POST', '/api/test', 'bob', { sparql: q.sparql.replace('Q1', 'Q3'), props: ['P18'] });
    expect(r.status).toBe(429);
    const b: any = await r.json();
    expect(b.busy).toBe(true);
    expect(b.retryAfter).toBeGreaterThan(0);
    expect(r.headers.get('retry-after')).toBe(String(b.retryAfter));
  });

  it('a slow or unreachable Wikidata is reported as retryable, and after such a failure the person may save without the check', async () => {
    wikidata('down');
    const t = await send('POST', '/api/test', 'cy', { sparql: q.sparql, props: ['P18'] });
    expect(t.status).toBe(503);
    expect(((await t.json()) as any).retryable).toBe(true);
    const anyway = await send('PUT', '/api/campaigns/slow-wikidata?create=1', 'cy', campaign(q.sparql, { unverified: true }));
    expect(anyway.status).toBe(200);                                                      // the failed test is what allows it
    expect(((await anyway.json()) as any).unverified).toBe(true);
    expect((await app.request('/api/campaigns/slow-wikidata')).status).toBe(200);

    const refused = await send('PUT', '/api/campaigns/needs-check?create=1', 'dee', campaign(q.sparql, { unverified: true }));
    expect(refused.status).not.toBe(200);                                                 // "unverified" alone is not enough: no failed check came before
    expect((await app.request('/api/campaigns/needs-check')).status).toBe(404);
  });

  it('a failed save says it can be retried, saves nothing, and allows the "save anyway" for that query only', async () => {
    wikidata('down');
    const first = await send('PUT', '/api/campaigns/failed-save?create=1', 'fay', campaign());
    expect(first.status).toBe(503);
    expect(((await first.json()) as any).retryable).toBe(true);
    expect((await app.request('/api/campaigns/failed-save')).status).toBe(404);
    const other = await send('PUT', '/api/campaigns/failed-save?create=1', 'fay', campaign(q.sparql.replace('Q1', 'Q5'), { unverified: true }));
    expect(other.status).not.toBe(200);                                                   // another query was never checked
    const same = await send('PUT', '/api/campaigns/failed-save?create=1', 'fay', campaign(q.sparql, { unverified: true }));
    expect(same.status).toBe(200);
  });

  it('a query that is wrong in itself is never saved without the check', async () => {
    wikidata('ok');
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, headers: new Headers(), json: async () => ({ results: { bindings: [] }, entities: {} }) })));
    const r = await send('PUT', '/api/campaigns/no-results?create=1', 'eve', campaign(q.sparql.replace('Q1', 'Q99'), { unverified: true }));
    expect(r.status).toBe(422);
    expect(((await r.json()) as any).error).toMatch(/no places|nothing|found/i);
  });
});
