/** A small cache that forgets the least recently used entries, bounded both by count and by total size (so it cannot eat the server's memory). */
export class Lru<V> {
  private map = new Map<string, { v: V; size: number }>();
  private bytes = 0;
  constructor(private maxEntries: number, private maxBytes: number, private sizeOf: (v: V) => number) {}

  get(key: string): V | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    this.map.delete(key); this.map.set(key, hit);          // now the most recently used
    return hit.v;
  }

  set(key: string, v: V) {
    const size = this.sizeOf(v);
    if (size > this.maxBytes) return;                      // never cache something bigger than the whole budget
    const old = this.map.get(key);
    if (old) { this.bytes -= old.size; this.map.delete(key); }
    this.map.set(key, { v, size });
    this.bytes += size;
    for (const [k, e] of this.map) {
      if (this.map.size <= this.maxEntries && this.bytes <= this.maxBytes) break;
      this.map.delete(k); this.bytes -= e.size;            // oldest first
    }
  }

  get size() { return this.map.size; }
}
