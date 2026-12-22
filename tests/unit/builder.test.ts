import { describe, expect, it } from 'vitest';
import { buildQuery, explainQuery, isPreset, presets, suggestSlug, suggestTitle, type Entity } from '../../core/builder';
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
    expect(suggestSlug({ classes: [cemetery], area })).toBe('cemetery-castilla-y-leon');
    expect(suggestSlug({ classes: [cemetery, church], area })).toBe('places-castilla-y-leon');
    expect(suggestSlug({ classes: [], area })).toBe('');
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
