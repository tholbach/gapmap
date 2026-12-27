import './env';                                  // must load first: auth reads SESSION_SECRET and BASE_URL when it is imported
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { readFileSync, existsSync } from 'node:fs';
import { app } from './app';
import { BASE_URL } from './auth';
import { checkTokenKey } from './tokens';
import { mountPages } from './pages';

// Production: serve the built frontend, with SPA fallback (for /c/<slug>, /of/<slug>, /in/<slug>). (GAPMAP_DIST: the end-to-end tests serve their own build.)
const DIST = process.env.GAPMAP_DIST ?? 'dist';
if (existsSync(DIST)) {
  // Built files have a hash in their name, so browsers and CDNs may keep them forever. The page itself is always rechecked.
  const files = serveStatic({
    root: `./${DIST}`,
    precompressed: true,                       // dist/*.br and *.gz were made at build time (scripts/precompress.mjs)
    onFound: (path, c) => { c.header('Cache-Control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'); },
  });
  mountPages(app, readFileSync(`${DIST}/index.html`, 'utf8'), BASE_URL, files);
}

const port = Number(process.env.PORT ?? 8787);
// Only this computer by default. The container image sets HOST=0.0.0.0 so that its published port works.
const hostname = process.env.HOST ?? '127.0.0.1';
const server = serve({ fetch: app.fetch, port, hostname }, () => console.log(`GapMap API on http://${hostname}:${port}`));

// Slow-connection attacks (slowloris): do not wait forever for a client to finish sending.
checkTokenKey();                               // a broken TOKEN_KEY stops the server here, not at the first upload
const s = server as unknown as import('node:http').Server;
s.headersTimeout = 15_000;
s.requestTimeout = 30_000;
s.keepAliveTimeout = 5_000;

// Finish what is running, then stop (docker stop sends SIGTERM).
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => { s.close(() => process.exit(0)); setTimeout(() => process.exit(0), 10_000).unref(); });
