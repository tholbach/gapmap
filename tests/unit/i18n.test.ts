import { describe, expect, it } from 'vitest';
import { errText, I18nError, LANGS, messages, t, tn, type Key, type Lang } from '../../core/i18n';

const langs = LANGS.map(l => l.id);
const keys = Object.keys(messages.en) as Key[];
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();

describe('translations', () => {
  it('every language has exactly the same keys', () => {
    for (const l of langs) expect(Object.keys(messages[l]).sort(), l).toEqual([...keys].sort());
  });

  it('every message is filled in', () => {
    for (const l of langs) for (const k of keys) expect(messages[l][k].trim().length, `${l}: ${k}`).toBeGreaterThan(0);
  });

  it('every language uses the same {placeholders} as English', () => {
    for (const l of langs) for (const k of keys) expect(placeholders(messages[l][k]), `${l}: ${k}`).toEqual(placeholders(messages.en[k]));
  });

  it('uses plain hyphens, never long dashes', () => {
    for (const l of langs) for (const k of keys) expect(messages[l][k], `${l}: ${k}`).not.toMatch(/[–—]/);
  });

  it('has a singular and a plural form for the counted messages', () => {
    for (const base of ['nb.count', 'ed.cats.count']) for (const form of ['one', 'other']) expect(keys).toContain(`${base}.${form}`);
  });
});

describe('t()', () => {
  it('fills placeholders and leaves unknown ones visible', () => {
    expect(t('time.min', { n: 5 }, 'en')).toBe('5 min ago');
    expect(t('time.min', {}, 'en')).toBe('{n} min ago');
  });

  it('translates per language', () => {
    expect(t('filter.all', {}, 'en')).toBe('All');
    expect(t('filter.all', {}, 'es')).toBe('Todos');
    expect(t('filter.all', {}, 'de')).toBe('Alle');
  });

  it('falls back to English, then to the key', () => {
    expect(t('filter.all', {}, 'xx' as Lang)).toBe('All');
    expect(t('no.such.key' as Key, {}, 'en')).toBe('no.such.key');
  });

  it('picks singular or plural', () => {
    expect(tn('ed.cats.count', 1, { list: 'A' }, 'en')).toBe('1 category: A');
    expect(tn('ed.cats.count', 3, { list: 'A | B | C' }, 'en')).toBe('3 categories: A | B | C');
  });
});

describe('errors', () => {
  it('an I18nError keeps an English message and renders in any language', () => {
    const e = new I18nError('err.rate');
    expect(e.message).toBe(t('err.rate', {}, 'en'));
    expect(errText(e, 'de')).toBe(t('err.rate', {}, 'de'));
    expect(errText(e, 'de')).not.toBe(e.message);
  });

  it('plain errors keep their own text', () => {
    expect(errText(new Error('boom'), 'de')).toBe('boom');
  });
});
