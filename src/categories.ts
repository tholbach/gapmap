import { checkCategories, findRedundant, searchCategories, suggestCategories, type CatInfo, type Suggestion } from '../core/categories';
import type { Item } from '../core/types';
import { t, type Key } from '../core/i18n';

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const WHY: Record<Suggestion['source'], Key> = {
  item: 'cat.why.item',
  neighbors: 'cat.why.neighbors',
  type: 'cat.why.type',
  place: 'cat.why.place',
  year: 'cat.why.year',
};

export interface CategoryState {
  /** Categories chosen by the user (without campaign-fixed ones). */
  chosen: string[];
  /** Campaign categories that are always added. */
  fixed: string[];
  /** True if the user said they do not know a category. */
  unknown: boolean;
  /** Ready to upload: at least one chosen category, or "I don't know". */
  valid: boolean;
}

/**
 * Category picker. Suggestions come from Wikidata and nearby Commons photos; the search box finds any real
 * category. A file never goes up without a category unless the user explicitly opts for the maintenance template.
 */
export function mountCategoryPicker(el: HTMLElement, it: Item, fixed: string[], onChange: () => void, year?: number): () => CategoryState {
  el.innerHTML = `<div class="cats"><b>${t('cat.header')}</b>
    ${fixed.length ? `<div class="chips">${fixed.map(c => `<label class="chip locked"><input type="checkbox" checked disabled> ${esc(c)} <span class="why">${t('cat.campaign')}</span></label>`).join('')}</div>` : ''}
    <div id="cat-list" class="chips"><span class="hint">${t('cat.looking')}</span></div>
    <input type="text" id="cat-q" placeholder="${t('cat.search')}" autocomplete="off">
    <ul id="cat-res" class="cat-res"></ul>
    <div class="warn" id="cat-warn"></div>
    <label class="check"><input type="checkbox" id="cat-unk"> ${t('cat.unknown')}</label>
  </div>`;
  const list = el.querySelector<HTMLElement>('#cat-list')!;
  const q = el.querySelector<HTMLInputElement>('#cat-q')!;
  const res = el.querySelector<HTMLElement>('#cat-res')!;
  const warn = el.querySelector<HTMLElement>('#cat-warn')!;
  const unk = el.querySelector<HTMLInputElement>('#cat-unk')!;

  const chosen = new Set<string>();
  const shown = new Map<string, Suggestion['source'] | 'search'>();   // everything currently listed as a chip
  const infos = new Map<string, CatInfo>();

  const renderChips = () => {
    list.innerHTML = [...shown.entries()].map(([name, src]) => `<label class="chip">
        <input type="checkbox" data-c="${esc(name)}" ${chosen.has(name) ? 'checked' : ''} ${unk.checked ? 'disabled' : ''}> ${esc(name)}
        <span class="why">${t(src === 'search' ? 'cat.why.search' : WHY[src])}</span></label>`).join('')
      || `<span class="hint">${t('cat.none')}</span>`;
    list.querySelectorAll<HTMLInputElement>('input[data-c]').forEach(cb => cb.addEventListener('change', () => {
      cb.checked ? chosen.add(cb.dataset.c!) : chosen.delete(cb.dataset.c!);
      afterChange();
    }));
  };

  // Redundancy check: a parent and its child together. Keep the specific one.
  let checkSeq = 0;
  const afterChange = async () => {
    const seq = ++checkSeq;
    warn.textContent = '';
    onChange();
    const names = [...chosen];
    if (names.length < 2) return;
    const missing = names.filter(n => !infos.has(n));
    if (missing.length) (await checkCategories(missing).catch(() => [])).forEach(i => infos.set(i.name, i));
    if (seq !== checkSeq) return;
    const red = findRedundant(names.map(n => infos.get(n)).filter((i): i is CatInfo => !!i));
    if (red.length) {
      const r = red[0];
      warn.innerHTML = `${t('cat.redundant', { parent: esc(r.parent), child: esc(r.child) })} <button type="button" class="linkbtn" id="cat-fix">${t('cat.removeBroader')}</button>`;
      warn.querySelector('#cat-fix')!.addEventListener('click', () => { chosen.delete(r.parent); renderChips(); afterChange(); });
    }
  };

  suggestCategories(it, { year }).then(sugs => {
    for (const s of sugs) { shown.set(s.name, s.source); if (s.preselect) chosen.add(s.name); }
    renderChips(); afterChange();
  }).catch(() => { list.innerHTML = `<span class="hint">${t('cat.fail')}</span>`; });

  let timer: number | undefined;
  q.addEventListener('input', () => {
    clearTimeout(timer);
    timer = window.setTimeout(async () => {
      const found = await searchCategories(q.value).catch(() => []);
      res.innerHTML = found.length ? found.map(n => `<li><button type="button" data-n="${esc(n)}">${esc(n)}</button></li>`).join('')
        : (q.value.trim().length >= 2 ? `<li class="hint">${t('cat.noMatch')}</li>` : '');
      res.querySelectorAll<HTMLButtonElement>('button[data-n]').forEach(b => b.addEventListener('click', async () => {
        const n = b.dataset.n!;
        const [info] = await checkCategories([n]).catch(() => []);
        if (info?.softRedirect) { warn.textContent = t('cat.redirect', { name: n }); return; }
        if (info) infos.set(info.name, info);
        if (!shown.has(n)) shown.set(n, 'search');
        chosen.add(n); q.value = ''; res.innerHTML = '';
        renderChips(); afterChange();
      }));
    }, 250);
  });

  unk.addEventListener('change', () => { renderChips(); q.disabled = unk.checked; onChange(); });

  return () => ({
    chosen: unk.checked ? [] : [...chosen], fixed, unknown: unk.checked,
    valid: unk.checked || chosen.size > 0,
  });
}
