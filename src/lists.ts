import * as api from './api';
import { campaignPath } from '../core/links';
import { errText, t } from '../core/i18n';
import { confirmDialog } from './dialog';
import { commonsFilePage, commonsThumb, fileCredits, type Credit } from '../core/commons';
import { creditFallbackHtml, creditHtml } from './credit';

const el = () => document.getElementById('lists') as HTMLElement;
/** A stable colour and initial for each campaign, so lists are easy to scan. */
const hue = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 360;
const avatar = (slug: string, title: string) => `<span class="av" data-h="${hue(slug)}">${esc((title.trim()[0] ?? '?').toUpperCase())}</span>`;
/** The colour comes from code (allowed by the Content Security Policy), not from a style attribute in the markup. */
const paintAvatars = (root: ParentNode) => root.querySelectorAll<HTMLElement>('[data-h]').forEach(a => a.style.setProperty('--h', a.dataset.h!));

const creditCache = new Map<string, Credit>();
/** Fill in the credit of every cover shown (one request for all of them). Until it arrives, each cover links to its Commons page. */
async function showCredits(root: ParentNode) {
  const lines = [...root.querySelectorAll<HTMLElement>('.credit-line[data-cover]')];
  const missing = [...new Set(lines.map(l => l.dataset.cover!).filter(n => !creditCache.has(n)))];
  if (missing.length) { try { for (const [n, c] of await fileCredits(missing)) creditCache.set(n, c); } catch { /* the Commons links stay */ } }
  for (const l of lines) { const c = creditCache.get(l.dataset.cover!); if (c) l.innerHTML = creditHtml(c, true); }
}
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export function closeLists() { el().hidden = true; el().innerHTML = ''; }

function shell(title: string, lead: string, body: string) {
  const e = el();
  e.hidden = false;
  e.innerHTML = `<div class="ed-wrap"><h2>${esc(title)}</h2><p class="lead">${esc(lead)}</p>${body}<div class="spacer"></div></div>`;
  return e;
}

/** All public campaigns, with a search box once the list gets long. Logged-in users also get "New campaign". */
export async function openCampaigns(user: string | null, devLogin = false) {
  const e = shell(t('campaigns.title'), t('campaigns.lead'), '<div class="hint">…</div>');
  let list: Awaited<ReturnType<typeof api.listCampaigns>> = [];
  try { list = await api.listCampaigns(); } catch (err) { e.querySelector('.hint')!.textContent = errText(err); return; }
  // Each campaign is a card with a banner: its cover photo from Commons (with the credit), or a colour made from its name.
  const card = (c: (typeof list)[number]) => `<article class="campcard">
      <a class="stretch" href="${campaignPath(c)}" data-nav aria-label="${esc(c.title)}"></a>
      <div class="banner" data-h="${hue(c.slug)}">
        ${c.cover ? `<img src="${esc(commonsThumb(c.cover, 640))}" alt="" loading="lazy"><span class="credit-line" data-cover="${esc(c.cover)}">${creditFallbackHtml(commonsFilePage(c.cover))}</span>`
                  : `<span class="banner-initial">${esc((c.title.trim()[0] ?? '?').toUpperCase())}</span>`}
      </div>
      <div class="cbody"><b>${esc(c.title)}</b>${c.description ? `<span class="desc">${esc(c.description)}</span>` : ''}
        <span class="by">${t('campaigns.by', { user: esc(c.owner ?? '') })}</span></div>${user && c.owner === user ? `
      <span class="owner-tools"><a href="${campaignPath(c)}/edit" data-nav aria-label="${t('maps.edit')}: ${esc(c.title)}" title="${t('maps.edit')}">✎</a><button type="button" class="del" data-slug="${esc(c.slug)}" aria-label="${t('dialog.delete')}: ${esc(c.title)}" title="${t('dialog.delete')}">🗑</button></span>` : ''}</article>`;
  // The first entry of the list; without a login it leads there first.
  const newCard = `<a class="newcard" ${user ? 'href="/new" data-nav' : 'href="/api/auth/login"'}>${t('drawer.new')}</a>`;
  e.querySelector('.ed-wrap')!.innerHTML = `<h2>${t('campaigns.title')}</h2><p class="lead">${t('campaigns.lead')}</p>
    ${user ? '' : `<div class="hint">${t('campaigns.loginToCreate')}</div><div class="loginrow"><a class="btn alt" href="/api/auth/login">${t('drawer.login')}</a>${devLogin ? ` <a class="btn alt" href="/api/auth/dev-login">${t('drawer.devLogin')}</a>` : ''}</div>`}
    ${list.length > 6 ? `<input type="text" id="cl-q" class="listsearch" placeholder="${esc(t('campaigns.search'))}" autocomplete="off">` : ''}
    <div id="cl-list" class="cards">${newCard}${list.map(card).join('') || `<div class="hint">${t('campaigns.none')}</div>`}</div><div class="spacer"></div>`;
  paintAvatars(e); void showCredits(e);
  // One listener for the whole list, so it also covers cards drawn again by the search. Deleting asks first.
  e.querySelector('#cl-list')!.addEventListener('click', async ev => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('button.del');
    const camp = btn && list.find(c => c.slug === btn.dataset.slug);
    if (!camp || !await confirmDialog(t('delete.campaign', { title: camp.title }), t('dialog.delete'))) return;
    try {
      await api.deleteCampaign(camp.slug);
      list = list.filter(c => c !== camp);
      btn!.closest('.campcard')!.remove();
    } catch (err) { e.querySelector('.lead')!.textContent = errText(err); }
  });
  const q = e.querySelector<HTMLInputElement>('#cl-q');
  q?.addEventListener('input', () => {
    const term = q.value.trim().toLowerCase();
    const hit = list.filter(c => !term || `${c.title} ${c.description} ${c.owner}`.toLowerCase().includes(term));
    e.querySelector('#cl-list')!.innerHTML = newCard + (hit.map(card).join('') || `<div class="hint">${t('campaigns.nomatch')}</div>`);
    paintAvatars(e); void showCredits(e);
  });
}

/** The user's private maps (with a "new map" field) and the campaigns they created. */
export async function openMaps(user: string | null, createMap: (title: string) => Promise<void>) {
  if (!user) { shell(t('maps.title'), t('maps.loginNeeded'), `<div class="loginrow"><a class="btn" href="/api/auth/login">${t('drawer.login')}</a></div>`); return; }
  const e = shell(t('maps.title'), t('maps.lead'), '<div class="hint">…</div>');
  let maps: api.MapRef[] = [], mine: api.MapRef[] = [];
  try { [maps, mine] = await Promise.all([api.listMyMaps(), api.listMyCampaigns()]); } catch (err) { e.querySelector('.hint')!.textContent = errText(err); return; }
  const delBtn = (slug: string, kind: 'map' | 'campaign', title: string) =>
    `<button type="button" class="del" data-slug="${slug}" data-kind="${kind}" data-title="${esc(title)}" aria-label="${t('dialog.delete')}" title="${t('dialog.delete')}">🗑</button>`;
  e.querySelector('.ed-wrap')!.innerHTML = `<h2>${t('maps.title')}</h2><p class="lead">${t('maps.lead')}</p>
    <form id="nm" class="newmap"><input type="text" maxlength="100" placeholder="${esc(t('map.newPh'))}" required><button class="btn" type="submit">${t('map.create')}</button></form>
    <div class="cards" id="list-maps">${maps.map(m => `<div class="listcard row"><a href="/m/${m.slug}" data-nav>${avatar(m.slug, m.title)}<span class="txt"><b>${esc(m.title)}</b><span class="by">🔒</span></span></a>${delBtn(m.slug, 'map', m.title)}</div>`).join('')}</div>
    <div class="hint" id="empty-maps" ${maps.length ? 'hidden' : ''}>${t('map.none')}</div>
    <h2 class="section-gap">${t('maps.campaigns')}</h2>
    <a class="btn" href="/new" data-nav>${t('drawer.new')}</a>
    <div class="cards" id="list-camps">${mine.map(c => `<div class="listcard row"><a href="${campaignPath(c)}" data-nav>${avatar(c.slug, c.title)}<span class="txt"><b>${esc(c.title)}</b>${c.visibility === 'unlisted' ? `<span class="by">🔗 ${t('maps.linkOnly')}</span>` : ''}</span></a><span class="rowlinks"><a href="${campaignPath(c)}/edit" data-nav class="edit">${t('maps.edit')}</a>${delBtn(c.slug, 'campaign', c.title)}</span></div>`).join('')}</div>
    <div class="hint" id="empty-camps" ${mine.length ? 'hidden' : ''}>${t('maps.noCampaigns')}</div>
    <div class="spacer"></div>`;
  paintAvatars(e);
  // Deleting asks first, names what is deleted, and only then removes the card.
  e.querySelectorAll<HTMLButtonElement>('button.del').forEach(btn => btn.addEventListener('click', async () => {
    const { slug, kind, title } = btn.dataset as { slug: string; kind: 'map' | 'campaign'; title: string };
    if (!await confirmDialog(t(kind === 'map' ? 'delete.map' : 'delete.campaign', { title }), t('dialog.delete'))) return;
    try {
      await api.deleteCampaign(slug);
      const host = btn.closest('.cards')!;
      btn.closest('.listcard')!.remove();
      if (!host.children.length) e.querySelector<HTMLElement>(kind === 'map' ? '#empty-maps' : '#empty-camps')!.hidden = false;
    } catch (err) { e.querySelector('.lead')!.textContent = errText(err); }
  }));
  e.querySelector<HTMLFormElement>('#nm')!.addEventListener('submit', async ev => {
    ev.preventDefault();
    const name = e.querySelector<HTMLInputElement>('#nm input')!.value.trim();
    if (!name) return;
    try { await createMap(name); } catch (err) { e.querySelector('.lead')!.textContent = errText(err); }
  });
}
