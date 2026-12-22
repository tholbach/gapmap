import { describe, expect, it } from 'vitest';
import { categoryWikitext, findRedundant, isNoise, checkCategories, type CatInfo } from '../../core/categories';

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
    for (const n of ['Photographs by John Doe', 'Quality images', 'Uploaded via Campaign:Wiki Loves Monuments', 'CC-BY-SA-4.0', 'Wiki Loves Monuments 2024', 'Files needing categories']) {
      expect(isNoise(n), n).toBe(true);
    }
    for (const n of ['Plaza Mayor, Salamanca', 'Cemeteries in Spain', 'Salamanca']) expect(isNoise(n), n).toBe(false);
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
