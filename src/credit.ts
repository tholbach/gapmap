import { t } from '../core/i18n';
import type { Credit } from '../core/commons';

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const link = (text: string, url: string | null, cls = '') => (url ? `<a${cls ? ` class="${cls}"` : ''} href="${esc(url)}" target="_blank" rel="noopener nofollow">${esc(text)}</a>` : cls ? `<span class="${cls}">${esc(text)}</span>` : esc(text));
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/**
 * The credit line shown with every Commons image: author (linked when Commons gives a link), licence (linked to
 * its legal text) and a link to the file page, where the full attribution lives.
 * `compact` drops the "Photo" label and the Commons link, for thumbnails whose picture already links to the file page.
 */
export function creditHtml(c: Credit, compact = false): string {
  const author = c.author ? link(clip(c.author, compact ? 40 : 90), c.authorUrl) : esc(t('credit.unknown'));
  const parts = [compact ? author : `${esc(t('credit.photo'))}: ${author}`];
  if (c.license) parts.push(link(c.license, c.licenseUrl, 'lic'));
  if (!compact) parts.push(link(t('credit.commons'), c.page));
  return `<span class="credit"${c.author ? ` title="${esc(c.author)}"` : ''}>${parts.join(' · ')}</span>`;
}

/** Shown immediately, before the lookup answers: a link to the file page, which always carries the full credit. */
export const creditFallbackHtml = (page: string) => `<span class="credit">${link(t('credit.commons'), page)}</span>`;
