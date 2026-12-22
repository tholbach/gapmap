/** Fetch wrapper for Wikidata: identifying User-Agent, a concurrency limit and one retry on 502/503. */
import { USER_AGENT as UA } from './ua';
const MAX_CONCURRENT = 3;

let active = 0;
const waiting: (() => void)[] = [];
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX_CONCURRENT) await new Promise<void>(r => waiting.push(r));
  active++;
  try { return await fn(); } finally { active--; waiting.shift()?.(); }
}

export const wdFetch: typeof fetch = (input, init = {}) => slot(async () => {
  const headers = { ...(init.headers as Record<string, string>), 'User-Agent': UA };
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(input, { ...init, headers });
    if ((res.status === 502 || res.status === 503) && attempt < 1) { await new Promise(r => setTimeout(r, 2000)); continue; }
    // Rate limited: wait as long as Wikidata asks (up to 30 s), once.
    if (res.status === 429 && attempt < 1) {
      const wait = Number(res.headers.get('retry-after') ?? 10);
      if (wait <= 30) { console.log(`WDQS 429, retrying in ${wait}s`); await new Promise(r => setTimeout(r, wait * 1000)); continue; }
    }
    return res;
  }
});
