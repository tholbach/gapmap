import { getLang, t } from '../core/i18n';
import { DESCRIPTION_LANGS, MAX_DESCRIPTIONS, type Description } from '../core/languages';

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/** The name of a language, written in another one. Falls back to the code if the browser does not know it. */
function langName(code: string, inLang: string): string {
  try { return new Intl.DisplayNames([inLang], { type: 'language' }).of(code) ?? code; } catch { return code; }
}

/**
 * The description fields of the photo form. One field, in the language of the interface, is there from the start;
 * "Add a language" opens a searchable list (like on Wikipedia) and adds one more field per language. Languages that
 * are left empty are simply not sent.
 */
export function mountDescriptions(host: HTMLElement, initialText: string, onChange: () => void) {
  const rows: { lang: string; text: string }[] = [{ lang: getLang(), text: initialText }];
  let picking = false;

  const render = (focus?: number) => {
    const single = rows.length === 1;
    host.innerHTML = rows.map((r, i) => `<div class="desc-row">
        <label>${t('photo.descIn', { lang: esc(langName(r.lang, getLang())) })}
          <input type="text" maxlength="500" data-i="${i}" lang="${r.lang}" value="${esc(r.text)}"></label>
        ${single ? '' : `<button type="button" class="desc-rm" data-rm="${i}" aria-label="${esc(t('photo.rmLang'))}" title="${esc(t('photo.rmLang'))}">×</button>`}
      </div>`).join('')
      + (rows.length < MAX_DESCRIPTIONS ? `<button type="button" class="pill-btn" data-add>${t('photo.addLang')}</button>` : '')
      + (picking ? `<div class="langpick"><input type="search" class="langsearch" placeholder="${esc(t('photo.langSearch'))}" autocomplete="off">
          <div class="langlist" role="listbox"></div></div>` : '');
    if (picking) { fillList(''); host.querySelector<HTMLInputElement>('.langsearch')!.focus(); }
    else if (focus !== undefined) host.querySelector<HTMLInputElement>(`input[data-i="${focus}"]`)?.focus();
  };

  const fillList = (term: string) => {
    const used = new Set(rows.map(r => r.lang));
    const q = term.trim().toLowerCase();
    const found = DESCRIPTION_LANGS.filter(c => !used.has(c)).map(c => ({ c, own: langName(c, c), ui: langName(c, getLang()) }))
      .filter(l => !q || l.c.includes(q) || l.own.toLowerCase().includes(q) || l.ui.toLowerCase().includes(q));
    host.querySelector('.langlist')!.innerHTML = found.length
      ? found.map(l => `<button type="button" role="option" data-pick="${l.c}">${esc(l.own)}${l.ui !== l.own ? ` <small>${esc(l.ui)}</small>` : ''}</button>`).join('')
      : `<div class="hint">${t('photo.langNone')}</div>`;
  };

  host.addEventListener('input', e => {
    const el = e.target as HTMLInputElement;
    if (el.matches('input[data-i]')) { rows[+el.dataset.i!].text = el.value; onChange(); }
    else if (el.matches('.langsearch')) fillList(el.value);
  });
  host.addEventListener('click', e => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-add],[data-rm],[data-pick]');
    if (!el) return;
    if (el.dataset.rm !== undefined && rows.length > 1) { rows.splice(+el.dataset.rm, 1); render(0); onChange(); }
    else if (el.dataset.add !== undefined) { picking = !picking; render(); }
    else if (el.dataset.pick) { rows.push({ lang: el.dataset.pick, text: '' }); picking = false; render(rows.length - 1); onChange(); }
  });
  host.addEventListener('keydown', e => { if (e.key === 'Escape' && picking) { picking = false; render(); } });

  render();
  return {
    /** The descriptions to send: the languages that have some text, the first one first. */
    values: (): Description[] => rows.map(r => ({ lang: r.lang, text: r.text.trim() })).filter(r => r.text),
    /** At least one language has a description. */
    valid: () => rows.some(r => r.text.trim()),
  };
}
