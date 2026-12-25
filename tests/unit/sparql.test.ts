import { describe, expect, it } from 'vitest';
import { loadArea, loadItems } from '../../core/sparql';
import { I18nError } from '../../core/i18n';

const WD = 'http://www.wikidata.org/entity/';
const row = (qid: string, lon: number, lat: number, file?: string) => ({
  item: { value: WD + qid },
  coord: { value: `Point(${lon} ${lat})` },
  ...(file ? { v: { value: 'http://commons.wikimedia.org/wiki/Special:FilePath/' + encodeURIComponent(file) } } : {}),
});

/** A fake Wikidata Query Service: answers by looking at the query it receives. */
function fakeWdqs(handler: (query: string) => unknown[] | { status: number }) {
  const queries: string[] = [];
  const fn = (async (url: string) => {
    const query = new URL(url).searchParams.get('query')!;
    queries.push(query);
    const out = handler(query);
    if (!Array.isArray(out)) return { ok: false, status: out.status };
    return { ok: true, status: 200, json: async () => ({ results: { bindings: out } }) };
  }) as unknown as typeof fetch;
  return { fn, queries };
}

const box = { west: -5.7, south: 40.9, east: -5.6, north: 41.0 };

describe('loadArea (explore mode)', () => {
  it('asks separately for items without a photo and for items with one', async () => {
    const { fn, queries } = fakeWdqs(q => (q.includes('FILTER NOT EXISTS') ? [row('Q1', -5.66, 40.96)] : [row('Q2', -5.65, 40.95, 'Foo Bar.jpg')]));
    const r = await loadArea(box, ['P18'], { fetch: fn });
    expect(queries).toHaveLength(2);
    expect(queries.some(q => q.includes('FILTER NOT EXISTS { ?item wdt:P18 [] }'))).toBe(true);
    expect(queries.every(q => q.includes('wikibase:box') && q.includes('Point(-5.7 40.9)'))).toBe(true);
    expect(r.truncated).toBe(false);
    const byId = Object.fromEntries(r.items.map(i => [i.qid, i]));
    expect(byId.Q1.have).toEqual({});
    expect(byId.Q2.have).toEqual({ P18: 'Foo Bar.jpg' });             // decoded file name
    expect(byId.Q1).toMatchObject({ lat: 40.96, lon: -5.66 });
  });

  it('says so when an area is too crowded for one query', async () => {
    const many = Array.from({ length: 2000 }, (_, i) => row(`Q${i + 1}`, -5.6, 40.9));
    const { fn } = fakeWdqs(q => (q.includes('FILTER NOT EXISTS') ? many : []));
    expect((await loadArea(box, ['P18'], { fetch: fn })).truncated).toBe(true);
  });

  it('skips rows without usable coordinates and counts an item once', async () => {
    const { fn } = fakeWdqs(q => (q.includes('FILTER NOT EXISTS') ? [row('Q1', -5.6, 40.9), { item: { value: WD + 'Q9' }, coord: { value: 'garbage' } }] : [row('Q1', -5.6, 40.9, 'A.jpg')]));
    const r = await loadArea(box, ['P18'], { fetch: fn });
    expect(r.items.map(i => i.qid)).toEqual(['Q1']);
    expect(r.items[0].have.P18).toBe('A.jpg');
  });
});

describe('loadItems (campaign mode)', () => {
  it('wraps the campaign query so Wikidata runs it first, then adds one light query per photo statement', async () => {
    const { fn, queries } = fakeWdqs(q => (q.includes('wdt:P625') ? [row('Q5', -5.6, 40.9), row('Q6', -5.5, 40.8)] : [{ item: { value: WD + 'Q6' }, v: { value: 'http://x/Special:FilePath/Pic.jpg' } }]));
    const items = await loadItems({ kind: 'campaign', sparql: 'SELECT ?item WHERE { ?item wdt:P31 wd:Q39614 } LIMIT 10' }, ['P18'], { fetch: fn });
    expect(queries).toHaveLength(2);
    expect(queries.every(q => q.includes('hint:Prior hint:runFirst true'))).toBe(true);
    expect(items.find(i => i.qid === 'Q6')!.have.P18).toBe('Pic.jpg');
    expect(items.find(i => i.qid === 'Q5')!.have).toEqual({});
  });
});

describe('errors from Wikidata', () => {
  const run = (status: number) => loadItems({ kind: 'campaign', sparql: 'SELECT ?item WHERE { } LIMIT 1' }, ['P18'], { fetch: fakeWdqs(() => ({ status })).fn });

  it('maps rate limiting and timeouts to readable, translatable errors', async () => {
    await expect(run(429)).rejects.toMatchObject({ key: 'err.rate' });
    await expect(run(504)).rejects.toMatchObject({ key: 'err.slow' });
    await expect(run(400)).rejects.toMatchObject({ key: 'err.queryFailed' });
    await expect(run(429)).rejects.toBeInstanceOf(I18nError);
  });

  it('a network error is what a 60 second Wikidata timeout looks like in a browser', async () => {
    const dead = (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    await expect(loadItems({ kind: 'campaign', sparql: 'x' }, ['P18'], { fetch: dead })).rejects.toMatchObject({ key: 'err.slow' });
  });

  it('lets a cancelled request through as an AbortError, not a Wikidata problem', async () => {
    const aborted = (async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }) as unknown as typeof fetch;
    await expect(loadArea(box, ['P18'], { fetch: aborted })).rejects.toMatchObject({ name: 'AbortError' });
  });
});
