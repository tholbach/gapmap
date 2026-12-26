import { describe, expect, it } from 'vitest';
import { categoryWikitext, findRedundant, isNoise, checkCategories, suggestCategories, type CatInfo } from '../../core/categories';

const info = (name: string, parents: string[] = []): CatInfo => ({ name, exists: true, softRedirect: false, parents });

describe('categoryWikitext', () => {
  it('writes one line per category and strips the prefix', () => {
    expect(categoryWikitext(['Salamanca', 'Category:Plaza Mayor, Salamanca'])).toBe('[[Category:Salamanca]]\n[[Category:Plaza Mayor, Salamanca]]');
  });

  it('falls back to the standard Uncategorized template with the date', () => {
    expect(categoryWikitext([], new Date(2026, 10, 5))).toBe('{{Uncategorized|year=2026|month=November|day=5}}');
  });
});

describe('findRedundant', () => {
  it('flags a category chosen together with its direct parent', () => {
    const picked = [info('Salamanca', ['Municipalities in the province of Salamanca']), info('Municipalities in the province of Salamanca')];
    expect(findRedundant(picked)).toEqual([{ parent: 'Municipalities in the province of Salamanca', child: 'Salamanca' }]);
  });

  it('ignores unrelated categories', () => {
    expect(findRedundant([info('Salamanca'), info('Valladolid')])).toEqual([]);
  });
});

describe('isNoise', () => {
  it('filters photographer and workflow categories out of the suggestions', () => {
    for (const n of ['Photographs by John Doe', 'Quality images', 'Uploaded via Campaign:Wiki Loves Monuments', 'CC-BY-SA-4.0', 'Wiki Loves Monuments 2024', 'Files needing categories', 'September 2026 in Kraków', 'Town halls in the Netherlands photographed in 2022', 'Orthophotos of Landkreis Biberach (PAN)', 'Vehicles in Kesklinn']) {
      expect(isNoise(n), n).toBe(true);
    }
    for (const n of ['Plaza Mayor, Salamanca', 'Cemeteries in Spain', 'Salamanca', 'March on Rome']) expect(isNoise(n), n).toBe(false);
  });
});

describe('checkCategories', () => {
  it('maps the API answer: missing, soft redirect and parents', async () => {
    const answer = {
      query: {
        normalized: [{ from: 'Category:good cat', to: 'Category:Good cat' }],
        pages: {
          '1': { title: 'Category:Good cat', categories: [{ title: 'Category:Parent' }] },
          '2': { title: 'Category:Old name', templates: [{ title: 'Template:Category redirect' }] },
          '-1': { title: 'Category:Nope', missing: '' },
        },
      },
    };
    const fake = (async () => ({ ok: true, json: async () => answer })) as unknown as typeof fetch;
    const [good, old, nope] = await checkCategories(['good cat', 'Old name', 'Nope'], { fetch: fake });
    expect(good).toMatchObject({ name: 'Good cat', exists: true, softRedirect: false, parents: ['Parent'] });
    expect(old).toMatchObject({ exists: true, softRedirect: true });
    expect(nope).toMatchObject({ exists: false });
  });

  it('asks for nothing when there is nothing to ask', async () => {
    const fake = (async () => { throw new Error('should not be called'); }) as unknown as typeof fetch;
    expect(await checkCategories([], { fetch: fake })).toEqual([]);
  });
});

describe('suggestCategories patterns', () => {
  const st = (value: unknown, rank = 'normal') => ({ rank, mainsnak: { datavalue: { value } } });
  const id = (q: string, rank?: string) => st({ id: q }, rank);

  /** A church in a village, in a province, in a region. Only `existing` categories exist on Commons. */
  const wiki = (church: string, existing: string[], itemClaims: object = {}, nearby: string[] = [], more: object = {}) => (async (url: string) => {
    const u = new URL(url);
    const p = u.searchParams;
    let body: any;
    if (u.hostname === 'www.wikidata.org') {
      const data: Record<string, any> = {
        [church]: { P31: [id('Qclass')], P131: [id('Qold', 'deprecated'), id('Qvillage')], ...itemClaims },
        Qclass: { P373: [st('Churches')] },
        Qvillage: { P373: [st('Villa')], P131: [id('Qprov')] },
        Qprov: { P373: [st('Province of X')], P131: [id('Qregion')] },
        Qregion: { P373: [st('Region')] },
        ...more,
      };
      const ids = p.get('ids')!.split('|');
      body = { entities: Object.fromEntries(ids.map(i => [i, { claims: data[i] ?? {} }])) };
    } else if (p.get('list') === 'geosearch' || p.get('generator') === 'geosearch') {
      // two photos at the spot sharing the `nearby` categories
      const photo = (n: number) => ({ pageid: n, title: `File:${n}.jpg`, coordinates: [{ lat: 42, lon: -3 }], categories: nearby.map(c => ({ title: `Category:${c}` })), imageinfo: [{ url: 'u', thumburl: 't' }] });
      body = { query: nearby.length ? { pages: { 1: photo(1), 2: photo(2) } } : {} };
    } else {
      const pages = (p.get('titles') ?? '').split('|').map((t, i) =>
        existing.includes(t.replace('Category:', '')) ? { title: t } : { title: t, missing: '' });
      body = { query: { pages: Object.fromEntries(pages.map((pg, i) => [String(i), pg])) } };
    }
    return { ok: true, json: async () => body };
  }) as unknown as typeof fetch;

  // The item lookup is memoised per id, so every case uses its own id for the church.
  const run = async (qid: string, existing: string[], year?: number, extra: object = {}, nearby: string[] = [], more: object = {}) => {
    const fake = wiki(qid, existing, extra, nearby, more);
    return (await suggestCategories({ qid, lat: 42 + Number(qid.slice(1)) / 100, lon: -3 }, { fetch: fake, year })).map(s => [s.source, s.name, s.preselect]);
  };

  it('takes the most specific existing level for the type and for the year', async () => {
    expect(await run('Q1', ['Churches in the Province of X', 'Churches in Region', '2026 in Villa', '2026 in Region'], 2026)).toEqual([
      ['type', 'Churches in the Province of X', true],
      ['year', '2026 in Villa', false],
    ]);
  });

  it('offers no type pattern when the item has its own category, but still the year', async () => {
    expect(await run('Q2', ['Church of Y', 'Churches in Villa', '2026 in Villa'], 2026, { P373: [st('Church of Y')] })).toEqual([
      ['item', 'Church of Y', true],
      ['year', '2026 in Villa', false],
    ]);
  });

  it('preselects the type pattern rather than a category of nearby photos', async () => {
    expect(await run('Q4', ['Views from the castle', 'Churches in Villa'], undefined, {}, ['Views from the castle'])).toEqual([
      ['type', 'Churches in Villa', true],
      ['neighbors', 'Views from the castle', false],
    ]);
  });

  it('preselects the nearby category when there is no pattern', async () => {
    expect(await run('Q5', ['Views from the castle'], undefined, {}, ['Views from the castle'])).toEqual([['neighbors', 'Views from the castle', true]]);
  });

  it('knows the spelling "the province of" and prefers it to the level above', async () => {
    expect(await run('Q6', ['Churches in the province of X', 'Churches in Region', '2026 in the province of X', '2026 in Region'], 2026)).toEqual([
      ['type', 'Churches in the province of X', true],
      ['year', '2026 in the province of X', false],
    ]);
  });

  it('finds type categories that are named with "of"', async () => {
    expect(await run('Q7', ['Churches of the province of X'])).toEqual([['type', 'Churches of the province of X', true]]);
  });

  it('preselects only one type: the closest one, and a catch-all class last', async () => {
    const types = { P31: [id('Qmon'), id('Qabbey'), id('Qclass')] };
    const more = { Qmon: { P373: [st('Monuments and memorials')] }, Qabbey: { P373: [st('Monasteries')] } };
    expect(await run('Q8', ['Monuments and memorials in Villa', 'Monasteries in Region', 'Churches in the province of X'], undefined, types, [], more)).toEqual([
      ['type', 'Monuments and memorials in Villa', false],
      ['type', 'Monasteries in Region', false],
      ['type', 'Churches in the province of X', true],
    ]);
  });

  it('offers no year without a date in the photo', async () => {
    expect(await run('Q3', ['Churches in Villa', '2026 in Villa'])).toEqual([['type', 'Churches in Villa', true]]);
  });
});
