/**
 * Fetch for Wikimedia APIs from the browser. Browsers send their own User-Agent and cannot change it, so the
 * Wikimedia policy asks apps to identify themselves with the Api-User-Agent header instead.
 * (Wikidata, Commons and the Query Service all allow this header in CORS requests.)
 * The server uses its own fetch with a real User-Agent (see server/ua.ts).
 */
export const APP_NAME = 'GapMap/3.0';

export const wmFetch: typeof fetch = (input, init = {}) => {
  const about = typeof location !== 'undefined' ? ` (${location.origin}/about)` : '';
  return fetch(input, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), 'Api-User-Agent': APP_NAME + about } });
};
