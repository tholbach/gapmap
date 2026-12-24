import { readFileSync } from 'node:fs';

/** "3.0" for package version 3.0.4: the part that names a release in change tags (patch releases keep the same tag). */
function read(): string {
  const env = (process.env.APP_VERSION ?? '').trim();
  let v = env;
  if (!v) {
    try { v = String(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version ?? ''); } catch { /* no package file */ }
  }
  const m = /^(\d{1,4})\.(\d{1,4})/.exec(v);
  return m ? `${m[1]}.${m[2]}` : '';
}
export const APP_VERSION = read();
