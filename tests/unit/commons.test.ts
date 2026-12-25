import { describe, expect, it } from 'vitest';
import { creditFrom, distanceM, fileCredit, nearbyFiles } from '../../core/commons';

const page = 'https://commons.wikimedia.org/wiki/File:X.jpg';

describe('creditFrom (attribution for images we show)', () => {
  it('reads author, author link and licence from Commons metadata', () => {
    const c = creditFrom({
      descriptionurl: page,
      extmetadata: {
        Artist: { value: '<a href="//commons.wikimedia.org/wiki/User:Jane_Doe" title="User:Jane Doe">Jane <b>Doe</b></a>' },
        LicenseShortName: { value: 'CC BY-SA 4.0' },
        LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0' },
      },
    }, 'fallback');
    expect(c).toEqual({
      author: 'Jane Doe',
      authorUrl: 'https://commons.wikimedia.org/wiki/User:Jane_Doe',
      license: 'CC BY-SA 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0',
      page,
    });
  });

  it('works with a plain-text author and no licence link', () => {
    const c = creditFrom({ descriptionurl: page, extmetadata: { Artist: { value: 'Ana García' }, LicenseShortName: { value: 'Public domain' } } }, 'fallback');
    expect(c).toMatchObject({ author: 'Ana García', authorUrl: null, license: 'Public domain', licenseUrl: null });
  });

  it('turns site-relative author links into absolute ones', () => {
    const c = creditFrom({ extmetadata: { Artist: { value: '<a href="/wiki/User:Bob">Bob</a>' } } }, page);
    expect(c.authorUrl).toBe('https://commons.wikimedia.org/wiki/User:Bob');
  });

  it('drops author links that are not normal web addresses', () => {
    const c = creditFrom({ extmetadata: { Artist: { value: '<a href="javascript:alert(1)">Eve</a>' }, LicenseUrl: { value: 'javascript:alert(2)' } } }, page);
    expect(c.authorUrl).toBeNull();
    expect(c.licenseUrl).toBeNull();
  });

  it('uses the Credit field when there is no author, and the file page as fallback', () => {
    const c = creditFrom({ extmetadata: { Credit: { value: 'Own work' } } }, page);
    expect(c).toMatchObject({ author: 'Own work', page });
  });

  it('survives completely missing metadata', () => {
    expect(creditFrom(undefined, page)).toEqual({ author: '', authorUrl: null, license: '', licenseUrl: null, page });
  });
});

describe('Commons requests', () => {
  it('nearbyFiles returns files nearest first, with credits and categories, and asks Commons once per spot', async () => {
    let calls = 0;
    const fake = (async (url: string) => {
      calls++;
      expect(url).toContain('generator=geosearch');
      expect(url).toContain('extmetadata');
      return { ok: true, json: async () => ({ query: { pages: {
        1: { title: 'File:Far.jpg', coordinates: [{ lat: 40.001, lon: -5 }], categories: [{ title: 'Category:Salamanca' }], imageinfo: [{ thumburl: 'https://t/far.jpg', descriptionurl: 'https://p/far', extmetadata: { Artist: { value: 'A' }, LicenseShortName: { value: 'CC0' } } }] },
        2: { title: 'File:Near.jpg', coordinates: [{ lat: 40.0001, lon: -5 }], categories: [], imageinfo: [{ thumburl: 'https://t/near.jpg', descriptionurl: 'https://p/near', extmetadata: {} }] },
        3: { title: 'File:NoThumb.jpg', imageinfo: [{}] },
      } } }) };
    }) as unknown as typeof fetch;
    const files = await nearbyFiles(40, -5, 500, 12, fake);
    expect(files.map(f => f.title)).toEqual(['Near.jpg', 'Far.jpg']);          // nearest first, files without a picture dropped
    expect(files[1].credit).toMatchObject({ author: 'A', license: 'CC0' });
    expect(files[1].categories).toEqual(['Salamanca']);
    await nearbyFiles(40, -5, 500, 12, fake);
    expect(calls).toBe(1);                                                    // memoised
  });

  it('does not cache a failed request', async () => {
    let n = 0;
    const flaky = (async () => (++n === 1 ? { ok: false, status: 500 } : { ok: true, json: async () => ({ query: { pages: {} } }) })) as unknown as typeof fetch;
    await expect(nearbyFiles(1, 1, 50, 5, flaky)).rejects.toThrow(/500/);
    await expect(nearbyFiles(1, 1, 50, 5, flaky)).resolves.toEqual([]);
  });

  it('fileCredit looks a file up by name', async () => {
    const fake = (async (url: string) => {
      expect(new URL(url).searchParams.get('titles')).toBe('File:My photo.jpg');
      return { ok: true, json: async () => ({ query: { pages: { 7: { imageinfo: [{ descriptionurl: page, extmetadata: { Artist: { value: 'Zoe' }, LicenseShortName: { value: 'CC BY 4.0' } } }] } } } }) };
    }) as unknown as typeof fetch;
    expect(await fileCredit('My photo.jpg', fake)).toMatchObject({ author: 'Zoe', license: 'CC BY 4.0' });
  });

  it('distanceM is symmetric', () => {
    const a = { lat: 40, lon: -5 }, b = { lat: 40.1, lon: -5.1 };
    expect(distanceM(a, b)).toBeCloseTo(distanceM(b, a), 6);
  });
});
