import type { Item } from '../core/types';

/**
 * Places the visitor has just uploaded a photo for. The data behind the map (Wikidata, our cache) needs a while to notice,
 * so for two days this device shows such a place as done, on its own. Only the item number and the file name are kept,
 * only in this browser, and an entry goes away as soon as the data shows a different image of its own.
 */
const KEY = 'gm_uploaded';
const KEEP_MS = 2 * 24 * 3600 * 1000;
type Store = Record<string, { file: string; at: number }>;

const read = (): Store => { try { const v = JSON.parse(localStorage.getItem(KEY) ?? '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
const write = (s: Store) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private window: the map still updates for this visit */ } };

export function rememberUpload(qid: string, file: string, now = Date.now()) {
  const s = read(); s[qid] = { file, at: now }; write(s);
}

/** Mark the remembered places as having an image. Returns how many were changed. */
export function applyUploads(items: Item[], now = Date.now()): number {
  const s = read();
  let changed = 0, dirty = false;
  for (const qid of Object.keys(s)) if (!(now - s[qid].at < KEEP_MS)) { delete s[qid]; dirty = true; }   // too old (or a broken entry)
  for (const it of items) {
    const e = s[it.qid];
    if (!e) continue;
    if (it.have.P18 && it.have.P18 !== e.file) { delete s[it.qid]; dirty = true; continue; }               // the data shows an image of its own: it caught up
    if (!it.have.P18) { it.have.P18 = e.file; changed++; }                                                 // (an image equal to ours is our own mark from before: keep it)
  }
  if (dirty) write(s);
  return changed;
}
