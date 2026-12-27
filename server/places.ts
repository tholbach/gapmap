import type { Campaign, Item } from '../core/types';
import { campaignPath } from '../core/links';

/** The most places named in the page. Places without a photo come first. */
export const MAX_LISTED = 500;
/** Structured data names fewer, to keep the page small. */
const MAX_STRUCTURED = 100;

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
/** JSON inside a script element: no character may be able to end it. */
const json = (v: unknown) => JSON.stringify(v).replace(/[<>&]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const qidOk = (q: string) => /^Q\d+$/.test(q);

/**
 * A campaign as readable text in its page: title, description and places. Search engines get real content, and people a
 * list they can read without the map. It stays in the page (folded), and the app only shows it on its own campaign.
 */
export function placesBlock(baseUrl: string, c: Pick<Campaign, 'slug' | 'prefix' | 'title' | 'description' | 'props'>, items: Item[]): string {
  const missing = (i: Item) => c.props.every(p => !i.have[p]);
  const open = items.filter(missing);
  const listed = [...open, ...items.filter(i => !missing(i))].filter(i => qidOk(i.qid)).slice(0, MAX_LISTED);
  const path = campaignPath(c), url = baseUrl + path;
  const data = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: c.title, url, ...(c.description ? { description: c.description } : {}),
    breadcrumb: { '@type': 'BreadcrumbList', itemListElement: [['GapMap', `${baseUrl}/`], ['Campaigns', `${baseUrl}/campaigns`], [c.title, url]]
      .map(([name, item], i) => ({ '@type': 'ListItem', position: i + 1, name, item })) },
    ...(listed.length ? { mainEntity: { '@type': 'ItemList', numberOfItems: items.length, itemListElement: listed.slice(0, MAX_STRUCTURED).map((i, n) => ({
      '@type': 'ListItem', position: n + 1,
      item: { '@type': 'Place', name: i.label, sameAs: `https://www.wikidata.org/entity/${i.qid}`, geo: { '@type': 'GeoCoordinates', latitude: i.lat, longitude: i.lon } },
    })) } } : {}),
  };
  return `<details id="places" data-path="${esc(path)}" data-n="${items.length}" data-m="${open.length}">
<summary>All places (${items.length})</summary>
<div class="places-body">
<h1>${esc(c.title)}</h1>${c.description ? `\n<p>${esc(c.description)}</p>` : ''}${items.length ? `
<p class="places-count">${items.length} places, ${open.length} still need a photo</p>
<ul>
${listed.map(i => `<li><a href="https://www.wikidata.org/wiki/${i.qid}" target="_blank" rel="noopener">${esc(i.label)}</a></li>`).join('\n')}
</ul>` : ''}
</div>
</details>
<script type="application/ld+json">${json(data)}</script>`;
}
