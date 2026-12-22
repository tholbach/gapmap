import { describe, expect, it } from 'vitest';
import { DESCRIPTION_LANGS, isDescriptionLang, MAX_DESCRIPTIONS } from '../../core/languages';
import { LANGS } from '../../core/i18n';

describe('description languages', () => {
  it('contains only plain lower-case codes, each once', () => {
    for (const c of DESCRIPTION_LANGS) expect(c, c).toMatch(/^[a-z]{2,3}$/);
    expect(new Set(DESCRIPTION_LANGS).size).toBe(DESCRIPTION_LANGS.length);
  });
  it('offers every language of the interface and a sensible maximum', () => {
    for (const l of LANGS) expect(isDescriptionLang(l.id), l.id).toBe(true);
    expect(MAX_DESCRIPTIONS).toBeGreaterThanOrEqual(3);
  });
  it('only accepts known codes, never other types or markup', () => {
    for (const bad of ['', 'EN', 'en ', 'en|1=x', 'xx', null, undefined, 5, {}, ['en']]) expect(isDescriptionLang(bad), String(bad)).toBe(false);
  });
});
