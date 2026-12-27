import type { Hono, MiddlewareHandler } from 'hono';
import { getCampaign, listPublicPaths } from './db';
import { renderPage, robotsTxt, sitemapXml } from './meta';
import { CAMPAIGN_RE, campaignPath } from '../core/links';

/**
 * The built frontend as search engines and chat apps see it: every page address gets its own head, plus robots.txt and
 * the sitemap. `files` serves the built files; the page itself is never taken from there, so that it always gets its head.
 */
export function mountPages(app: Hono, page: string, baseUrl: string, files: MiddlewareHandler) {
  const base = baseUrl.replace(/\/+$/, '');
  app.get('/robots.txt', c => c.text(robotsTxt(base)));
  app.get('/sitemap.xml', c => c.body(sitemapXml(base, listPublicPaths()), 200, { 'Content-Type': 'application/xml; charset=utf-8' }));
  app.use('/*', (c, next) => (c.req.path === '/' || c.req.path === '/index.html' ? next() : files(c, next)));
  app.get('*', c => {
    const url = new URL(c.req.url);
    if (url.pathname.startsWith('/api/')) return c.notFound();
    if (url.pathname === '/index.html') return c.redirect('/' + url.search, 301);
    // Every campaign opens under any of the three words, but has one address: the others lead there.
    const m = CAMPAIGN_RE.exec(url.pathname);
    const camp = m && /^[A-Za-z0-9_-]{3,40}$/.test(m[2]) ? getCampaign(m[2]) : null;
    if (camp && camp.visibility !== 'private' && url.pathname.replace(/\/$/, '') !== campaignPath(camp)) return c.redirect(campaignPath(camp) + url.search, 301);
    const r = renderPage(page, base, url.pathname, getCampaign);
    return c.html(r.html, r.status, { 'Cache-Control': 'no-cache' });
  });
}
