import { checkCommonsFile, commonsFilePage, commonsThumb, fileCredit, parseCommonsFile, searchCommonsImages, type CoverCandidate } from '../core/commons';
import { errText, t } from '../core/i18n';
import { creditFallbackHtml, creditHtml } from './credit';

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/** Looks like something to look up directly (a link, "File:...", or a file name) rather than words to search for. */
const isDirect = (s: string) => /^https?:\/\//i.test(s) || /^(File|Image):/i.test(s) || /\.[A-Za-z0-9]{2,5}$/.test(s);

/**
 * Choose the cover photo of a campaign from Wikimedia Commons: search by words, or paste a file name or link.
 * Shows the chosen photo with its credit, so people see exactly who made it and under which licence.
 */
export function mountCoverPicker(el: HTMLElement, initial: string | null, onChange: (name: string | null) => void) {
  let selected = initial;
  let timer: number | undefined, ctl: AbortController | null = null, seq = 0;

  function showChosen() {
    el.innerHTML = `<div class="cover-chosen"><img src="${esc(commonsThumb(selected!, 640))}" alt="">
      <div class="cover-meta"><div class="credit-block">${creditFallbackHtml(commonsFilePage(selected!))}</div>
        <div class="row"><button type="button" class="btn alt" data-a="change">${t('cover.change')}</button><button type="button" class="btn alt danger-alt" data-a="remove">${t('cover.remove')}</button></div></div></div>`;
    fileCredit(selected!).then(c => { const b = el.querySelector('.credit-block'); if (b) b.innerHTML = creditHtml(c); }).catch(() => { /* the file page link stays */ });
    el.querySelector('[data-a=change]')!.addEventListener('click', showSearch);
    el.querySelector('[data-a=remove]')!.addEventListener('click', () => { selected = null; onChange(null); showSearch(); });
  }

  function pick(name: string) { selected = name; onChange(name); showChosen(); }

  function showSearch() {
    el.innerHTML = `<input type="text" class="cover-q" placeholder="${esc(t('cover.ph'))}" autocomplete="off" aria-label="${esc(t('cover.label'))}">
      <div class="cover-note hint" aria-live="polite"></div><div class="cover-results"></div>`;
    const input = el.querySelector<HTMLInputElement>('.cover-q')!;
    const note = el.querySelector<HTMLElement>('.cover-note')!;
    const grid = el.querySelector<HTMLElement>('.cover-results')!;

    const render = (items: CoverCandidate[]) => {
      grid.innerHTML = items.map((c, i) => `<button type="button" class="cover-res" data-i="${i}"><img src="${esc(c.thumb)}" alt="" loading="lazy"><span class="cap">${creditHtml(c.credit, true)}</span></button>`).join('');
      grid.querySelectorAll<HTMLButtonElement>('.cover-res').forEach(b => b.addEventListener('click', e => { if ((e.target as HTMLElement).closest('a')) return; pick(items[+b.dataset.i!].name); }));
    };

    async function run() {
      const q = input.value.trim();
      ctl?.abort();
      grid.innerHTML = ''; note.textContent = '';
      if (q.length < 2) return;
      const my = ++seq, c = ctl = new AbortController();
      note.textContent = t('cover.searching');
      try {
        if (isDirect(q)) {
          const name = parseCommonsFile(q);
          if (!name) { note.textContent = t('cover.unreadable'); return; }
          const found = await checkCommonsFile(name);
          if (my !== seq) return;
          if (!found.exists || !found.image) { note.textContent = t('srv.badCover'); return; }
          note.textContent = '';
          render([{ name: found.name, thumb: commonsThumb(found.name, 320), credit: await fileCredit(found.name) }]);
        } else {
          const found = await searchCommonsImages(q, undefined, c.signal);
          if (my !== seq) return;
          note.textContent = found.length ? '' : t('cover.none');
          render(found);
        }
      } catch (e) { if ((e as Error).name !== 'AbortError') note.textContent = errText(e); }
    }
    input.addEventListener('input', () => { clearTimeout(timer); timer = window.setTimeout(run, 400); });
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); void run(); } });
  }

  if (selected) showChosen(); else showSearch();
}
