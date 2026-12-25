import type { Item } from '../core/types';

/**
 * Runs of a campaign query on Wikidata, shared between "test" and "save".
 *  - The result of a successful run is kept for a while under a fingerprint of the query, so saving a query that was just
 *    tested does not ask Wikidata again.
 *  - A run that is still going is joined, not repeated: pressing "save" while the automatic test runs waits for that test.
 * Only successful results are kept, and only a few, so memory stays small.
 */
type Query = { sparql: string; props: string[]; items?: string[] };
type Run = (c: Query) => Promise<Item[]>;

const KEEP_MS = 15 * 60_000, MAX_ENTRIES = 30;
const done = new Map<string, { items: Item[]; at: number }>();
const running = new Map<string, Promise<Item[]>>();

export const fingerprint = (c: Query) => JSON.stringify([c.sparql.trim(), [...c.props].sort(), [...(c.items ?? [])].sort()]);

export type Shared = { items: Item[]; how: 'cache' | 'joined' | 'ran' } | 'busy';

/**
 * Answer from a recent run, join a running one, or start one through `gate` (which may refuse with 'busy' to keep one
 * person from running many queries at once).
 */
export async function sharedRun(c: Query, run: Run, gate: <T>(fn: () => Promise<T>) => Promise<T | 'busy'>): Promise<Shared> {
  const key = fingerprint(c);
  const hit = done.get(key);
  if (hit && Date.now() - hit.at < KEEP_MS) return { items: hit.items, how: 'cache' };
  const going = running.get(key);
  if (going) return { items: await going, how: 'joined' };

  const started = await gate(() => {
    const p = run(c).then(items => {
      done.set(key, { items, at: Date.now() });
      while (done.size > MAX_ENTRIES) done.delete(done.keys().next().value!);       // oldest first
      return items;
    }).finally(() => running.delete(key));
    running.set(key, p);
    p.catch(() => {});                                                               // joiners and the caller handle the error
    return p;
  });
  return started === 'busy' ? 'busy' : { items: started, how: 'ran' };
}

export function forgetRuns() { done.clear(); running.clear(); }        // for tests
