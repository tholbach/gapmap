import { describe, expect, it } from 'vitest';
import { buildQuery, englishName, explainQuery, isPreset, plural, presets, suggestSlug, suggestTitle, type Entity } from '../../core/builder';
import { checkUserQuery } from '../../core/validate';
import { setLang } from '../../core/i18n';

const cemetery: Entity = { id: 'Q39614', label: 'Cemetery', description: '' };
const church: Entity = { id: 'Q16970', label: 'Church building', description: '' };
const area: Entity = { id: 'Q5739', label: 'Castilla y León', description: 'autonomous community' };

describe('guided campaign builder', () => {
  it('builds a simple query with one direct class and one transitive area path', () => {
    const q = buildQuery({ classes: [cemetery], area });
    expect(q).toContain('?item wdt:P31 wd:Q39614');
    expect(q).toContain('?item wdt:P131* wd:Q5739');
    expect(q).toMatch(/LIMIT 3000$/);
    expect(checkUserQuery(q)).toMatchObject({ ok: true, tips: [] });
  });

  it('uses a VALUES list for several types', () => {
    const q = buildQuery({ classes: [cemetery, church], area });
    expect(q).toContain('VALUES ?kind { wd:Q39614 wd:Q16970 }');
    expect(checkUserQuery(q).ok).toBe(true);
  });

  it('stays empty until it has a type and a place', () => {
    expect(buildQuery({ classes: [], area })).toBe('');
    expect(buildQuery({ classes: [cemetery], area: null })).toBe('');
  });

  it('never lets a bad id into the query', () => {
    expect(buildQuery({ classes: [{ ...cemetery, id: 'Q1; DROP' }], area })).toBe('');
    expect(buildQuery({ classes: [cemetery], area: { ...area, id: 'x' } })).toBe('');
  });

  it('clamps the limit', () => {
    expect(buildQuery({ classes: [cemetery], area, limit: 999999 })).toMatch(/LIMIT 10000$/);
    expect(buildQuery({ classes: [cemetery], area, limit: 0 })).toMatch(/LIMIT 1$/);
  });

  it('keeps line breaks in labels out of the query comments', () => {
    const q = buildQuery({ classes: [{ ...cemetery, label: 'Bad\nlabel' }], area });
    expect(q.split('\n')).toHaveLength(4);
  });

  it('suggests a URL-safe slug', () => {
    expect(suggestSlug({ classes: [cemetery], area })).toBe('cemeteries-in-castilla-y-leon');
    expect(suggestSlug({ classes: [cemetery, church], area })).toBe('places-in-castilla-y-leon');
    expect(suggestSlug({ classes: [], area })).toBe('');
  });

  it('always builds the web address from the English names, in whatever language GapMap is shown', () => {
    setLang('de');
    const friedhof: Entity = { id: 'Q39614', label: 'Friedhof', description: '', en: 'cemetery' };
    const kastilien: Entity = { id: 'Q5739', label: 'Kastilien und León', description: '', en: 'Castile and León' };
    expect(suggestSlug({ classes: [friedhof], area: kastilien })).toBe('cemeteries-in-castile-and-leon');
    expect(suggestSlug({ classes: [friedhof], area: kastilien }, 'c')).toBe('cemeteries-in-castile-and-leon');
    expect(suggestSlug({ classes: [friedhof], area: kastilien }, 'of')).toBe('cemeteries-in-castile-and-leon');
    expect(suggestSlug({ classes: [friedhof], area: kastilien }, 'in')).toBe('castile-and-leon-of-cemeteries');
    expect(suggestSlug({ classes: [friedhof, church], area: kastilien }, 'of')).toBe('places-in-castile-and-leon');
    expect(presets().find(p => p.id === 'Q39614')?.en).toBe('cemetery');          // the presets carry their English name, too
    setLang('en');
  });

  it('names two or three kinds in the address, and falls back to "places" only when that gets too long or too many', () => {
    const airport: Entity = { id: 'Q1248784', label: 'Flughafen', description: '', en: 'airport' };
    const heliport: Entity = { id: 'Q502074', label: 'Hubschrauberlandeplatz', description: '', en: 'heliport' };
    const small: Entity = { id: 'Q1', label: 'Segovia', description: '' };
    expect(suggestSlug({ classes: [airport], area: small })).toBe('airports-in-segovia');
    expect(suggestSlug({ classes: [airport, heliport], area: small })).toBe('airports-and-heliports-in-segovia');
    expect(suggestSlug({ classes: [airport, heliport, { ...airport, id: 'Q9', en: 'cave' }], area: small })).toBe('airports-heliports-and-caves-in-segovia');
    expect(suggestSlug({ classes: [airport, heliport, airport, heliport], area: small })).toBe('places-in-segovia');
    expect(suggestSlug({ classes: [airport, heliport], area }, 'of')).toBe('places-in-castilla-y-leon');     // too long with this region
  });

  it('keeps long addresses within 40 characters and never ends on a dash', () => {
    const long: Entity = { id: 'Q1', label: 'x', description: '', en: 'Castilla-La Mancha autonomous community of Spain' };
    const s = suggestSlug({ classes: [cemetery], area: long }, 'of');
    expect(s.length).toBeLessThanOrEqual(40);
    expect(s).not.toMatch(/-$/);
    expect(s).toMatch(/^[a-z0-9-]+$/);
  });

  it('makes simple English plurals', () => {
    expect(['cemetery', 'church building', 'castle', 'bridge', 'museum', 'monument', 'church', 'fox', 'key'].map(plural))
      .toEqual(['cemeteries', 'church buildings', 'castles', 'bridges', 'museums', 'monuments', 'churches', 'foxes', 'keys']);
  });

  it('looks up the English name of an item, and says nothing when it cannot', async () => {
    const ok = async (u: any) => ({ ok: true, json: async () => ({ entities: { Q39614: { labels: { en: { value: 'cemetery' } } } } }), url: String(u) }) as any;
    expect(await englishName('Q39614', { fetch: ok })).toBe('cemetery');
    expect(await englishName('Q39614', { fetch: async () => { throw new Error('offline'); } })).toBeNull();
    expect(await englishName('Q39614', { fetch: async () => ({ ok: false }) as any })).toBeNull();
    expect(await englishName('x; DROP', { fetch: ok })).toBeNull();
  });

  it('suggests a title and an explanation in the current language', () => {
    setLang('en');
    expect(suggestTitle({ classes: [cemetery], area })).toBe('Cemetery in Castilla y León');
    expect(suggestTitle({ classes: [cemetery, church], area })).toBe('Places in Castilla y León');
    expect(explainQuery({ classes: [cemetery], area })).toContain('Castilla y León');
    setLang('de');
    expect(suggestTitle({ classes: [cemetery, church], area })).toBe('Orte in Castilla y León');
    setLang('es');
    expect(suggestTitle({ classes: [cemetery, church], area })).toBe('Lugares en Castilla y León');
    setLang('en');
  });

  it('offers named presets in every language', () => {
    for (const l of ['en', 'es', 'de'] as const) {
      setLang(l);
      const list = presets();
      expect(list).toHaveLength(12);
      expect(list.every(p => /^Q\d+$/.test(p.id) && p.label && p.label !== `kind.${p.id}`)).toBe(true);
    }
    setLang('en');
    expect(isPreset('Q39614')).toBe(true);
    expect(isPreset('Q42')).toBe(false);
  });
});
