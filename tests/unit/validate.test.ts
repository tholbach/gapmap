import { describe, expect, it } from 'vitest';
import { checkUserQuery, MAX_LIMIT } from '../../core/validate';

const ok = 'SELECT ?item WHERE { ?item wdt:P31 wd:Q39614. ?item wdt:P131* wd:Q5739. } LIMIT 2000';

describe('checkUserQuery', () => {
  it('accepts a normal campaign query without declaring prefixes', () => {
    const r = checkUserQuery(ok);
    expect(r.ok).toBe(true);
    expect(r.problems).toEqual([]);
    expect(r.tips).toEqual([]);
  });

  it('rejects anything that is not a SELECT', () => {
    const r = checkUserQuery('CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o } LIMIT 5');
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toMatch(/SELECT/);
  });

  it('requires the ?item variable', () => {
    const r = checkUserQuery('SELECT ?x WHERE { ?x wdt:P31 wd:Q39614 } LIMIT 10');
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/\?item/);
  });

  it('accepts SELECT * as it exposes ?item', () => {
    expect(checkUserQuery('SELECT * WHERE { ?item wdt:P31 wd:Q39614 } LIMIT 10').ok).toBe(true);
  });

  it('requires a LIMIT and caps it', () => {
    expect(checkUserQuery('SELECT ?item WHERE { ?item wdt:P31 wd:Q39614 }').ok).toBe(false);
    expect(checkUserQuery(`SELECT ?item WHERE { ?item wdt:P31 wd:Q39614 } LIMIT ${MAX_LIMIT + 1}`).ok).toBe(false);
    expect(checkUserQuery(`SELECT ?item WHERE { ?item wdt:P31 wd:Q39614 } LIMIT ${MAX_LIMIT}`).ok).toBe(true);
  });

  it('forbids calls to other endpoints but allows the Wikibase label service', () => {
    const other = 'SELECT ?item WHERE { SERVICE <https://example.org/sparql> { ?item ?p ?o } } LIMIT 5';
    expect(checkUserQuery(other).ok).toBe(false);
    const label = 'SELECT ?item WHERE { ?item wdt:P31 wd:Q39614. SERVICE wikibase:label { bd:serviceParam wikibase:language "en". } } LIMIT 5';
    expect(checkUserQuery(label).ok).toBe(true);
  });

  it('reports a syntax error without throwing', () => {
    const r = checkUserQuery('SELECT ?item WHERE {');
    expect(r.ok).toBe(false);
    expect(r.problems).toHaveLength(1);
  });

  it('only advises, and does not block, when there are several transitive paths', () => {
    const q = 'SELECT ?item WHERE { ?item wdt:P31/wdt:P279* wd:Q39614. ?item wdt:P131* wd:Q5739. } LIMIT 10';
    const r = checkUserQuery(q);
    expect(r.ok).toBe(true);
    expect(r.tips).toHaveLength(1);
  });

  it('answers in the requested language', () => {
    expect(checkUserQuery('SELECT ?item WHERE { ?item wdt:P31 wd:Q39614 }', 'es').problems[0]).toMatch(/LIMIT/);
    expect(checkUserQuery('SELECT ?item WHERE { ?item wdt:P31 wd:Q39614 }', 'de').problems[0]).toMatch(/Abfrage/);
  });
});
