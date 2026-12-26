import { commonsThumb } from '../core/commons';
import type { Campaign } from '../core/types';
import { CAMPAIGN_EDIT_RE, CAMPAIGN_RE, campaignPath } from './../core/links';

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

const DEFAULT_DESCRIPTION = 'Find Wikidata items that need a photo, and add yours.';

/**
 * Link previews (chat apps, social networks) read the page without running scripts, so a campaign link has to carry its
 * title, description and cover photo in the HTML itself. Public and link-only campaigns get this (link-only ones are also kept out of search engines); everything inserted is escaped.
 */
export function injectShareMeta(html: string, baseUrl: string, campaign: Pick<Campaign, 'slug' | 'prefix' | 'title' | 'description' | 'cover' | 'visibility'> | null): string {
  if (!campaign || campaign.visibility === 'private') return html;
  const title = `${clip(campaign.title, 80)} · GapMap`;
  const description = clip((campaign.description || '').trim() || DEFAULT_DESCRIPTION, 200);
  return withHead(html, {
    title, description, url: `${baseUrl}${campaignPath(campaign)}`,
    image: campaign.cover ? commonsThumb(campaign.cover, 1200) : undefined,
    robots: campaign.visibility === 'unlisted' ? NOINDEX : undefined,
  });
}

const NOINDEX = 'noindex, nofollow';

/** Put title, description, canonical address and link-preview tags into the page. Everything is escaped. */
function withHead(html: string, h: { title: string; description: string; url: string; image?: string; robots?: string }): string {
  const tags = [
    ['og:type', 'website'], ['og:site_name', 'GapMap'], ['og:title', h.title], ['og:description', h.description], ['og:url', h.url],
    ...(h.image ? [['og:image', h.image]] : []),
    ['twitter:card', h.image ? 'summary_large_image' : 'summary'], ['twitter:title', h.title], ['twitter:description', h.description],
    ...(h.image ? [['twitter:image', h.image]] : []),
  ].map(([k, v]) => `<meta property="${k}" content="${esc(v)}">`);
  const head = [
    ...(h.robots ? [`<meta name="robots" content="${h.robots}">`] : []),
    `<meta name="description" content="${esc(h.description)}">`,
    `<link rel="canonical" href="${esc(h.url)}">`,
    ...tags,
  ].join('\n  ');
  return html
    .replace(/<title>[^<]*<\/title>/, () => `<title>${esc(h.title)}</title>`)
    .replace('</head>', () => `  ${head}\n</head>`);                      // functions: a "$" in the text stays a "$"
}

/** The public pages that are not campaigns. */
export const PUBLIC_PAGES: Record<string, { title: string; description: string }> = {
  '/': { title: 'GapMap · Find places that still need a photo', description: 'A map of Wikidata items without a photo. Find one near you, take the picture and add it to Wikimedia Commons.' },
  '/campaigns': { title: 'Campaigns · GapMap', description: 'Photo campaigns for Wikimedia Commons: pick a theme or a region and help fill the gaps.' },
  '/about': { title: 'About · GapMap', description: 'What GapMap does, what happens to your data, and who runs it.' },
};
/** Pages of the app that belong to one person: they work, but search engines should not list them. */
const PERSONAL = /^\/(maps|admin|new|m\/[^/]+)$/;

type Camp = Parameters<typeof injectShareMeta>[2];

/** The HTML and status for any page address of the app. `find` looks a campaign up by its name. */
export function renderPage(html: string, baseUrl: string, pathname: string, find: (slug: string) => Camp): { status: 200 | 404; html: string } {
  const path = pathname.replace(/(.)\/$/, '$1');
  const hidden = (status: 200 | 404) => ({ status, html: html.replace('</head>', () => `  <meta name="robots" content="${NOINDEX}">\n</head>`) });
  const page = Object.hasOwn(PUBLIC_PAGES, path) ? PUBLIC_PAGES[path] : null;
  if (page) return { status: 200, html: withHead(html, { ...page, url: `${baseUrl}${path}` }) };
  if (PERSONAL.test(path) || CAMPAIGN_EDIT_RE.test(path)) return hidden(200);
  const m = CAMPAIGN_RE.exec(path);
  const campaign = m && /^[A-Za-z0-9_-]{3,40}$/.test(m[2]) ? find(m[2]) : null;
  // An unknown campaign and a private map under a campaign address look the same from outside: there is nothing here.
  if (!campaign || campaign.visibility === 'private') return hidden(404);
  return { status: 200, html: injectShareMeta(html, baseUrl, campaign) };
}

export const robotsTxt = (baseUrl: string) => `User-agent: *\nDisallow: /api/auth/\nDisallow: /api/admin/\n\nSitemap: ${baseUrl}/sitemap.xml\n`;

export function sitemapXml(baseUrl: string, campaignPaths: string[]): string {
  const urls = [...Object.keys(PUBLIC_PAGES), ...campaignPaths].map(p => `  <url><loc>${esc(baseUrl + p)}</loc></url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}
