import * as api from './api';
import { t } from '../core/i18n';

const el = () => document.getElementById('about') as HTMLElement;
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
/** A web address becomes a link, anything else stays plain text. */
const linkify = (v: string) => (/^https?:\/\//i.test(v) ? `<a href="${esc(v)}" target="_blank" rel="noopener">${esc(v)}</a>` : esc(v));

export function closeAbout() { el().hidden = true; el().innerHTML = ''; }

/** What the app is, where data goes, who to contact. Contact and source come from the operator's settings. */
export async function openAbout() {
  const cfg = await api.getConfig().catch(() => ({ contact: null, source: null }));
  const e = el();
  e.hidden = false;
  e.innerHTML = `<div class="ed-wrap">
    <h2>${t('about.title')}</h2>
    <p class="lead">${t('about.what')}</p>
    <section class="card"><h3>${t('about.h.privacy')}</h3>
      <ul>${(['location', 'photos', 'account', 'logs', 'tiles', 'search', 'local'] as const).map(k => `<li>${t(`about.p.${k}`)}</li>`).join('')}</ul></section>
    <section class="card"><h3>${t('about.h.rules')}</h3><p>${t('about.rules')}</p></section>
    <section class="card"><h3>${t('about.h.credits')}</h3><p>${t('about.credits')}</p></section>
    <section class="card"><h3>${t('about.h.contact')}</h3>
      <p>${cfg.contact ? t('about.contact.set', { contact: linkify(cfg.contact) }) : t('about.contact.none')}</p>
      <p>${cfg.source ? t('about.source.set', { url: linkify(cfg.source) }) : t('about.source.none')}</p></section>
    <div class="spacer"></div></div>`;
}
