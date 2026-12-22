import { describe, expect, it } from 'vitest';
import { checkCommonsFile, commonsFilePage, commonsThumb, fileCredits, parseCommonsFile, searchCommonsImages } from '../../core/commons';

const fakeFetch = (answer: unknown, ok = true, status = 200) => (async () => ({ ok, status, json: async () => answer })) as unknown as typeof fetch;

describe('parseCommonsFile: whatever a person pastes becomes a file name', () => {
  const same = 'Plaza Mayor Salamanca.jpg';

  it('accepts a bare name, with underscores or a File: prefix', () => {
    expect(parseCommonsFile(same)).toBe(same);
    expect(parseCommonsFile('Plaza_Mayor_Salamanca.jpg')).toBe(same);
    expect(parseCommonsFile('File:Plaza_Mayor_Salamanca.jpg')).toBe(same);
    expect(parseCommonsFile('  file:Plaza Mayor Salamanca.jpg  ')).toBe(same);
    expect(parseCommonsFile('Image:Plaza Mayor Salamanca.jpg')).toBe(same);
  });

  it('accepts the different kinds of Commons links', () => {
    for (const url of [
      'https://commons.wikimedia.org/wiki/File:Plaza_Mayor_Salamanca.jpg',
      'https://commons.m.wikimedia.org/wiki/File:Plaza_Mayor_Salamanca.jpg',
      'https://commons.wikimedia.org/wiki/File:Plaza%20Mayor%20Salamanca.jpg#filelinks',
      'https://commons.wikimedia.org/wiki/Special:FilePath/Plaza_Mayor_Salamanca.jpg?width=300',
      'https://commons.wikimedia.org/w/index.php?title=File:Plaza_Mayor_Salamanca.jpg&action=edit',
      'https://upload.wikimedia.org/wikipedia/commons/a/ab/Plaza_Mayor_Salamanca.jpg',
      'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Plaza_Mayor_Salamanca.jpg/640px-Plaza_Mayor_Salamanca.jpg',
      'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/Plaza_Mayor_Salamanca.jpg/960px-Plaza_Mayor_Salamanca.jpg?utm_source=commons.wikimedia.org',
    ]) expect(parseCommonsFile(url), url).toBe(same);
  });

  it('keeps accents and unusual but legal characters', () => {
    expect(parseCommonsFile('File:Catedral de León (fachada) - 2019.JPG')).toBe('Catedral de León (fachada) - 2019.JPG');
  });

  it('refuses other websites, page links that are not files, and junk', () => {
    for (const bad of ['', '   ', 'https://example.org/wiki/File:X.jpg', 'https://evil.example/https://commons.wikimedia.org/File:X.jpg',
      'https://commons.wikimedia.org/', 'https://commons.wikimedia.org/wiki/Category:Salamanca', 'no extension', 'javascript:alert(1)', 'File:'])
      expect(parseCommonsFile(bad), bad).toBeNull();
  });

  it('refuses characters MediaWiki forbids in titles, which also keeps markup out of a stored name', () => {
    for (const bad of ['A<b>.jpg', 'A[B].jpg', 'A|B.jpg', 'A{B}.jpg', 'A#B.jpg', 'A/B.jpg', 'A\\B.jpg', 'A\nB.jpg', '"><img src=x onerror=1>.jpg']) expect(parseCommonsFile(bad), bad).toBeNull();
    expect(parseCommonsFile('x'.repeat(300) + '.jpg')).toBeNull();
  });
});

describe('addresses of a Commons picture', () => {
  it('builds a resized picture address and the file page, encoded', () => {
    expect(commonsThumb('Plaza Mayor (Salamanca).jpg', 800)).toBe('https://commons.wikimedia.org/wiki/Special:FilePath/Plaza_Mayor_(Salamanca).jpg?width=800');
    expect(commonsThumb('A&B?.jpg')).toContain('A%26B%3F.jpg');
    expect(commonsFilePage('Plaza Mayor.jpg')).toBe('https://commons.wikimedia.org/wiki/File:Plaza_Mayor.jpg');
  });
});

describe('searchCommonsImages', () => {
  const meta = (artist: string) => ({ Artist: { value: artist }, LicenseShortName: { value: 'CC BY 4.0' } });
  const answer = { query: { pages: {
    11: { title: 'File:Second.jpg', index: 2, imageinfo: [{ thumburl: 'https://t/second.jpg', extmetadata: meta('Bob') }] },
    10: { title: 'File:First.jpg', index: 1, imageinfo: [{ thumburl: 'https://t/first.jpg', extmetadata: meta('Ann') }] },
    12: { title: 'File:NoPicture.jpg', index: 3, imageinfo: [{}] },
  } } };

  it('returns pictures in Commons order, with credits, and skips files without a thumbnail', async () => {
    const found = await searchCommonsImages('salamanca plaza', fakeFetch(answer));
    expect(found.map(f => f.name)).toEqual(['First.jpg', 'Second.jpg']);
    expect(found[0]).toMatchObject({ thumb: 'https://t/first.jpg', credit: { author: 'Ann', license: 'CC BY 4.0' } });
  });

  it('asks Commons for bitmap pictures only, a handful at a time', async () => {
    let url = '';
    await searchCommonsImages('castle', (async (u: string) => { url = u; return { ok: true, json: async () => ({}) }; }) as unknown as typeof fetch);
    const p = new URL(url).searchParams;
    expect(p.get('gsrsearch')).toBe('castle filetype:bitmap');
    expect(p.get('gsrnamespace')).toBe('6');
    expect(Number(p.get('gsrlimit'))).toBeLessThanOrEqual(12);
  });

  it('does not search for one letter, and reports a failed request', async () => {
    expect(await searchCommonsImages('a', fakeFetch(answer))).toEqual([]);
    await expect(searchCommonsImages('castle', fakeFetch({}, false, 503))).rejects.toThrow(/503/);
  });
});

describe('checkCommonsFile (the server uses it before accepting a cover)', () => {
  const page = (o: object) => ({ query: { pages: { 1: o } } });

  it('accepts a real picture and returns its canonical name', async () => {
    const r = await checkCommonsFile('plaza.jpg', fakeFetch(page({ title: 'File:Plaza.jpg', imageinfo: [{ mime: 'image/jpeg' }] })));
    expect(r).toEqual({ exists: true, image: true, name: 'Plaza.jpg' });
  });

  it('says so when the file does not exist', async () => {
    expect((await checkCommonsFile('nope.jpg', fakeFetch(page({ title: 'File:Nope.jpg', missing: '' })))).exists).toBe(false);
    expect((await checkCommonsFile('nope.jpg', fakeFetch({ query: { pages: {} } }))).exists).toBe(false);
  });

  it('knows a file that is not a picture (a PDF or a sound)', async () => {
    expect((await checkCommonsFile('paper.pdf', fakeFetch(page({ title: 'File:Paper.pdf', imageinfo: [{ mime: 'application/pdf' }] })))).image).toBe(false);
    expect((await checkCommonsFile('song.ogg', fakeFetch(page({ title: 'File:Song.ogg', imageinfo: [{ mime: 'audio/ogg' }] })))).image).toBe(false);
  });

  it('follows redirects and asks for them to be followed', async () => {
    let url = '';
    const r = await checkCommonsFile('old name.jpg', (async (u: string) => { url = u; return { ok: true, json: async () => page({ title: 'File:New name.jpg', imageinfo: [{ mime: 'image/png' }] }) }; }) as unknown as typeof fetch);
    expect(new URL(url).searchParams.get('redirects')).toBe('1');
    expect(r.name).toBe('New name.jpg');
  });
});

describe('fileCredits (one request for many covers)', () => {
  it('matches each file to its credit even when Commons normalises the names', async () => {
    const answer = { query: {
      normalized: [{ from: 'File:first.jpg', to: 'File:First.jpg' }],
      pages: {
        1: { title: 'File:First.jpg', imageinfo: [{ descriptionurl: 'https://p/first', extmetadata: { Artist: { value: 'Ann' }, LicenseShortName: { value: 'CC0' } } }] },
        2: { title: 'File:Second.jpg', imageinfo: [{ descriptionurl: 'https://p/second', extmetadata: { Artist: { value: 'Bob' } } }] },
      },
    } };
    let url = '';
    const map = await fileCredits(['first.jpg', 'Second.jpg', 'first.jpg'], (async (u: string) => { url = u; return { ok: true, json: async () => answer }; }) as unknown as typeof fetch);
    expect(new URL(url).searchParams.get('titles')).toBe('File:first.jpg|File:Second.jpg');    // asked once, no duplicates
    expect(map.get('first.jpg')).toMatchObject({ author: 'Ann', license: 'CC0' });
    expect(map.get('Second.jpg')).toMatchObject({ author: 'Bob' });
  });

  it('does not ask for nothing, and falls back to the file page for an unknown file', async () => {
    expect((await fileCredits([], fakeFetch({}))).size).toBe(0);
    const map = await fileCredits(['ghost.jpg'], fakeFetch({ query: { pages: {} } }));
    expect(map.get('ghost.jpg')).toMatchObject({ author: '', page: 'https://commons.wikimedia.org/wiki/File:ghost.jpg' });
  });
});
