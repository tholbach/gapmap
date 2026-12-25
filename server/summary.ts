import { BASE_URL } from './auth';

/**
 * The edit summary GapMap leaves on Commons and Wikidata, so the community can see which tool made an edit and find it.
 * It names the tool and points to it:
 *  - TOOL_WIKI_PAGE (for example "Commons:GapMap"): a link to the tool's documentation page on the wiki itself, which is
 *    what the community prefers (summaries only turn wiki links into links),
 *  - otherwise the public address of this installation, when it is a real https address,
 *  - otherwise just "with GapMap" (never a localhost address).
 */
export function editSummary(action: string, opts: { base?: string; wikiPage?: string } = {}): string {
  const page = (opts.wikiPage ?? process.env.TOOL_WIKI_PAGE ?? '').trim().replace(/_/g, ' ');
  if (page && /^[^\[\]{}|<>#\u0000-\u001f]{1,100}$/.test(page)) return `${action} with [[${page}|GapMap]]`;
  try {
    const u = new URL(opts.base ?? BASE_URL);
    const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname) || u.hostname.endsWith('.local');
    if (u.protocol === 'https:' && !local) return `${action} with GapMap (${u.origin}/about)`;
  } catch { /* no usable address: fall through */ }
  return `${action} with GapMap`;
}
