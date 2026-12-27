import { describe, expect, it } from 'vitest';
import { fetchNamesAndTypes } from '../../core/sparql';

describe('names and kinds for lists', () => {
  const row = (qid: string, label: string, type?: string) => ({ item: { value: `http://www.wikidata.org/entity/${qid}` }, itemLabel: { value: label }, ...(type ? { typeLabel: { value: type } } : {}) });
  const fake = (rows: object[], calls: string[] = []) => (async (url: string) => { calls.push(url); return { ok: true, status: 200, json: async () => ({ results: { bindings: rows } }) }; }) as unknown as typeof fetch;

  it('joins several kinds, ignores Q-ids standing in for a missing name, and asks once', async () => {
    const calls: string[] = [];
    const opts = { fetch: fake([row('Q11', 'Old mill', 'windmill'), row('Q11', 'Old mill', 'museum'), row('Q11', 'Old mill', 'house'), row('Q12', 'Q12', 'Q999')], calls) };
    const found = await fetchNamesAndTypes(['Q11', 'Q12', 'not an id'], 'en', opts);
    expect(found.get('Q11')).toEqual({ label: 'Old mill', type: 'windmill, museum' });
    expect(found.get('Q12')).toEqual({ label: '', type: '' });
    await fetchNamesAndTypes(['Q11', 'Q12'], 'en', opts);
    expect(calls).toHaveLength(1);
    expect(decodeURIComponent(calls[0])).not.toContain('not an id');
  });
});
