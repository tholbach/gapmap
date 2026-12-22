/**
 * How the server identifies itself to Wikimedia (User-Agent policy: a distinctive name plus a way to reach you).
 * Set CONTACT_URL (a page about the tool or a contact page) in .env. USER_AGENT overrides everything.
 */
export const CONTACT_URL = process.env.CONTACT_URL?.trim() || '';
export const SOURCE_URL = process.env.SOURCE_URL?.trim() || '';

export const USER_AGENT = process.env.USER_AGENT?.trim()
  || `GapMap/${process.env.npm_package_version ?? '0.1'} (${CONTACT_URL || 'local development'}) Node.js`;

if (!process.env.USER_AGENT && !CONTACT_URL) {
  console.warn('[gapmap] CONTACT_URL is not set. Wikimedia asks every client to send contact info in its User-Agent. Set it before going public.');
}
