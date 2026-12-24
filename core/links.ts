/**
 * The address of a campaign reads like a sentence, and its organizer picks the opening word:
 *   /c/<name>   "campaign"           /of/monuments-in-castilla-y-leon   "photos of ..."           /in/castilla-y-la-mancha-cemeteries   "photos in ..."
 * The name (slug) is unique across all three, so every campaign can be opened under any of the words. The chosen one is the
 * canonical address: the others lead there, and it is the one shown, shared and put into link previews.
 */
export const CAMPAIGN_PREFIXES = ['c', 'of', 'in'] as const;
export type CampaignPrefix = (typeof CAMPAIGN_PREFIXES)[number];
export const DEFAULT_PREFIX: CampaignPrefix = 'c';

export const isPrefix = (v: unknown): v is CampaignPrefix => typeof v === 'string' && (CAMPAIGN_PREFIXES as readonly string[]).includes(v);
/** "/of/monuments" for a campaign (a missing or unknown word means "c"). */
export const campaignPath = (c: { slug: string; prefix?: unknown }) => `/${isPrefix(c.prefix) ? c.prefix : DEFAULT_PREFIX}/${c.slug}`;

const WORDS = CAMPAIGN_PREFIXES.join('|');
/** Matches a campaign address: group 1 is the word, group 2 the name. */
export const CAMPAIGN_RE = new RegExp(`^/(${WORDS})/([^/]+)/?$`);
/** Matches the editor address of a campaign. */
export const CAMPAIGN_EDIT_RE = new RegExp(`^/(?:${WORDS})/([^/]+)/edit/?$`);
