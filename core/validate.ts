import { Parser } from 'sparqljs';
import { t, type Lang } from './i18n';

export const MAX_LIMIT = 10000;

const PREFIXES: Record<string, string> = {
  wd: 'http://www.wikidata.org/entity/', wdt: 'http://www.wikidata.org/prop/direct/',
  p: 'http://www.wikidata.org/prop/', ps: 'http://www.wikidata.org/prop/statement/',
  pq: 'http://www.wikidata.org/prop/qualifier/', psv: 'http://www.wikidata.org/prop/statement/value/',
  pqv: 'http://www.wikidata.org/prop/qualifier/value/', wdno: 'http://www.wikidata.org/prop/novalue/',
  wds: 'http://www.wikidata.org/entity/statement/', wdv: 'http://www.wikidata.org/value/',
  wikibase: 'http://wikiba.se/ontology#', bd: 'http://www.bigdata.com/rdf#', hint: 'http://www.bigdata.com/queryHints#',
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#', rdfs: 'http://www.w3.org/2000/01/rdf-schema#',
  schema: 'http://schema.org/', skos: 'http://www.w3.org/2004/02/skos/core#', xsd: 'http://www.w3.org/2001/XMLSchema#',
  geo: 'http://www.opengis.net/ont/geosparql#', mwapi: 'https://www.mediawiki.org/ontology#API/',
};

/** `problems` block saving. `tips` are advice only. */
export interface QueryCheck { ok: boolean; problems: string[]; tips: string[]; }

function walk(node: any, fn: (n: any) => void) {
  if (!node || typeof node !== 'object') return;
  fn(node);
  for (const v of Array.isArray(node) ? node : Object.values(node)) walk(v, fn);
}

/**
 * Check a campaign query. Blocking problems make `ok` false; `tips` are advice only. Messages are in `lang`.
 * Runs in the browser (live feedback in the editor) and on the server (the real gate).
 */
export function checkUserQuery(q: string, lang?: Lang): QueryCheck {
  const problems: string[] = [];
  const tips: string[] = [];
  let parsed: any;
  try {
    parsed = new Parser({ prefixes: PREFIXES }).parse(q);
  } catch (e) {
    const lines = String((e as Error).message).split('\n').filter(l => l.trim());
    const hint = lines.find(l => /^Expecting|Unknown prefix|Unexpected/.test(l)) ?? lines[0] ?? 'Syntax error';
    return { ok: false, problems: [t('q.syntax', { hint: hint.slice(0, 200) }, lang)], tips };
  }
  if (parsed.type !== 'query' || parsed.queryType !== 'SELECT') {
    return { ok: false, problems: [t('q.onlySelect', {}, lang)], tips };
  }
  const vars: any[] = parsed.variables;
  const hasItem = Array.isArray(vars) && vars.some(v =>
    v?.value === '*' || v?.value === 'item' || v?.variable?.value === 'item');
  if (!hasItem) problems.push(t('q.needItem', {}, lang));

  // FROM / FROM NAMED would make the endpoint load data from elsewhere.
  if (parsed.from?.default?.length || parsed.from?.named?.length) problems.push(t('q.noFrom', {}, lang));

  let transitive = 0;
  walk(parsed.where, n => {
    if (n.type === 'service' && !String(n.name?.value ?? '').startsWith('http://wikiba.se/ontology#')) {
      problems.push(t('q.service', {}, lang));
    }
    if (n.type === 'path' && (n.pathType === '*' || n.pathType === '+')) transitive++;
  });

  if (!parsed.limit) problems.push(t('q.needLimit', {}, lang));
  else if (parsed.limit > MAX_LIMIT) problems.push(t('q.limitBig', { max: MAX_LIMIT }, lang));
  if (transitive > 1) tips.push(t('q.tipTransitive', { n: transitive }, lang));

  return { ok: problems.length === 0, problems, tips };
}
