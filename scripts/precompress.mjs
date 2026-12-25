// Compress the built files once, at build time (Brotli and gzip), so the server can send them without any per-request work.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const dir = process.argv[2] ?? 'dist';
const EXT = /\.(js|mjs|css|html|svg|json|webmanifest|txt|xml)$/i;
let n = 0, before = 0, after = 0;
(function walk(d) {
  for (const name of readdirSync(d)) {
    const p = join(d, name);
    if (statSync(p).isDirectory()) { walk(p); continue; }
    if (!EXT.test(name) || /\.(br|gz)$/.test(name)) continue;
    const buf = readFileSync(p);
    if (buf.length < 1024) continue;                       // tiny files are not worth it
    const br = brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: buf.length } });
    writeFileSync(p + '.br', br);
    writeFileSync(p + '.gz', gzipSync(buf, { level: 9 }));
    n++; before += buf.length; after += br.length;
  }
})(dir);
console.log(`precompressed ${n} files in ${dir}: ${(before / 1024).toFixed(0)} KB -> ${(after / 1024).toFixed(0)} KB (brotli)`);
