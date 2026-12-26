import { describe, expect, it } from 'vitest';
import { injectShareMeta, renderPage, robotsTxt, sitemapXml } from '../../server/meta';

const PAGE = '<!doctype html><html><head><title>GapMap</title></head><body></body></html>';
const base = 'https://gapmap.example.org';
const camp = { slug: 'cemeteries', title: 'Cemeteries of Castile', description: 'Help photograph them.', cover: 'Cemetery gate.jpg', visibility: undefined };

describe('link previews for campaigns', () => {
  it('puts the title, description and cover photo into the page for crawlers', () => {
    const html = injectShareMeta(PAGE, base, camp);
    expect(html).toContain('<title>Cemeteries of Castile · GapMap</title>');
    expect(html).toContain('<meta property="og:title" content="Cemeteries of Castile · GapMap">');
    expect(html).toContain('<meta property="og:description" content="Help photograph them.">');
    expect(html).toContain('<meta property="og:url" content="https://gapmap.example.org/c/cemeteries">');
    expect(html).toContain('<meta property="og:image" content="https://commons.wikimedia.org/wiki/Special:FilePath/Cemetery_gate.jpg?width=1200">');
    expect(html).toContain('content="summary_large_image"');
    expect(html.indexOf('og:title')).toBeLessThan(html.indexOf('</head>'));
  });

  it('names the chosen address as the canonical one', () => {
    expect(injectShareMeta(PAGE, base, { ...camp, prefix: 'of' })).toContain('<meta property="og:url" content="https://gapmap.example.org/of/cemeteries">');
    expect(injectShareMeta(PAGE, base, { ...camp, prefix: 'in' })).toContain('/in/cemeteries">');
  });

  it('keeps a campaign that is open only by link out of search engines, but still lets chat apps preview it', () => {
    const html = injectShareMeta(PAGE, base, { ...camp, visibility: 'unlisted' });
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">');
    expect(html).toContain('og:title');
    expect(injectShareMeta(PAGE, base, camp)).not.toContain('noindex');
  });

  it('works without a cover or a description', () => {
    const html = injectShareMeta(PAGE, base, { ...camp, cover: undefined, description: '' });
    expect(html).not.toContain('og:image');
    expect(html).toContain('content="summary"');
    expect(html).toContain('Find Wikidata items that need a photo');
  });

  it('escapes everything, so a hostile title cannot break out of the tag', () => {
    const html = injectShareMeta(PAGE, base, { ...camp, title: '"><script>alert(1)</script>', description: `' onload='alert(1)" <img src=x>`, cover: 'a"b.jpg' });
    expect(html).not.toMatch(/<script>alert/);
    expect(html).not.toMatch(/<img src=x>/);
    expect(html).not.toMatch(/content="[^"]*"[^>]*onload=/);
    expect(html).toContain('&quot;&gt;&lt;script&gt;');
    expect((html.match(/<meta /g) ?? []).length).toBe(11);                       // still exactly the tags we meant to add
  });

  it('never exposes a private map and leaves other pages alone', () => {
    expect(injectShareMeta(PAGE, base, { ...camp, visibility: 'private' })).toBe(PAGE);
    expect(injectShareMeta(PAGE, base, null)).toBe(PAGE);
  });

  it('shortens very long text', () => {
    const html = injectShareMeta(PAGE, base, { ...camp, description: 'x'.repeat(500) });
    const d = /og:description" content="([^"]*)"/.exec(html)![1];
    expect(d.length).toBeLessThanOrEqual(200);
    expect(d.endsWith('…')).toBe(true);
  });
});

describe('the head of every page', () => {
  const find = (slug: string) => ({
    cemeteries: camp,
    'by-link': { ...camp, slug: 'by-link', visibility: 'unlisted' as const },
    secret: { ...camp, slug: 'secret', title: 'My secret tour', visibility: 'private' as const },
  } as Record<string, any>)[slug] ?? null;
  const at = (path: string) => renderPage(PAGE, base, path, find);

  it('gives home, the campaign list and About their own title, description and canonical address', () => {
    for (const path of ['/', '/campaigns', '/about']) {
      const r = at(path);
      expect(r.status).toBe(200);
      expect(r.html).toContain(`<link rel="canonical" href="${base}${path}">`);
      expect(r.html).toContain('<meta name="description"');
      expect(r.html).toContain('og:title');
      expect(r.html).not.toContain('noindex');
      expect(r.html).not.toContain('<title>GapMap</title>');
    }
    expect(at('/about/').html).toContain(`href="${base}/about">`);
  });

  it('names one canonical address for a campaign', () => {
    expect(at('/c/cemeteries').html).toContain(`<link rel="canonical" href="${base}/c/cemeteries">`);
  });

  it('keeps personal pages and private maps out of search engines, without naming them', () => {
    for (const path of ['/maps', '/admin', '/new', '/m/secret', '/c/cemeteries/edit', '/c/by-link']) {
      expect(at(path).status, path).toBe(200);
      expect(at(path).html, path).toContain('noindex');
    }
    expect(at('/m/secret').html).not.toContain('secret tour');
  });

  it('answers "not found" for unknown pages and campaigns, and for a private map under a campaign address', () => {
    for (const path of ['/nothing', '/c/does-not-exist', '/c/secret', '/constructor']) {
      const r = at(path);
      expect(r.status, path).toBe(404);
      expect(r.html, path).toContain('noindex');
      expect(r.html, path).not.toContain('secret tour');
    }
  });

  it('lists the public pages and campaigns in the sitemap, and robots.txt points to it', () => {
    const xml = sitemapXml(base, ['/of/cemeteries']);
    for (const p of ['/', '/campaigns', '/about', '/of/cemeteries']) expect(xml).toContain(`<loc>${base}${p}</loc>`);
    expect(robotsTxt(base)).toContain(`Sitemap: ${base}/sitemap.xml`);
  });
});
