/**
 * Which wikis uploads and edits go to. The default is the TEST wikis, so nothing can reach the real Commons or Wikidata
 * by accident: that needs WIKI_TARGET=prod, set on purpose.
 */
export type WikiTarget = 'test' | 'prod';
export const WIKI_TARGET: WikiTarget = process.env.WIKI_TARGET === 'prod' ? 'prod' : 'test';

const SITES = {
  test: { commons: 'https://test-commons.wikimedia.org', wikidata: 'https://test.wikidata.org' },
  prod: { commons: 'https://commons.wikimedia.org', wikidata: 'https://www.wikidata.org' },
} as const;

export const COMMONS_SITE = SITES[WIKI_TARGET].commons;
export const WIKIDATA_SITE = SITES[WIKI_TARGET].wikidata;
export const COMMONS_API = `${COMMONS_SITE}/w/api.php`;
export const WIKIDATA_API = `${WIKIDATA_SITE}/w/api.php`;
export const siteName = (site: string) => new URL(site).hostname;
