import { commonsThumb } from '../core/commons';
import type { Campaign } from '../core/types';
import { campaignPath } from './../core/links';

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
  const hidden = campaign.visibility === 'unlisted' ? '<meta name="robots" content="noindex, nofollow">\n  ' : '';
  const tags = hidden + [
    ['og:type', 'website'], ['og:site_name', 'GapMap'], ['og:title', title], ['og:description', description],
    ['og:url', `${baseUrl}${campaignPath(campaign)}`],
    ...(campaign.cover ? [['og:image', commonsThumb(campaign.cover, 1200)]] : []),
    ['twitter:card', campaign.cover ? 'summary_large_image' : 'summary'], ['twitter:title', title], ['twitter:description', description],
    ...(campaign.cover ? [['twitter:image', commonsThumb(campaign.cover, 1200)]] : []),
  ].map(([k, v]) => `<meta property="${k}" content="${esc(v)}">`).join('\n  ');
  return html
    .replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`)
    .replace('</head>', `  ${tags}\n</head>`);
}
