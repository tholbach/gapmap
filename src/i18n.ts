import { isLang, setLang, t, type Key, type Lang } from '../core/i18n';

const STORE = 'gm_lang';

/** Language of the interface: the user's saved choice, else the browser's first supported language, else English. */
export function initLang(): Lang {
  let lang: Lang | null = null;
  try { const s = localStorage.getItem(STORE); if (isLang(s)) lang = s; } catch { /* storage blocked */ }
  if (!lang) {
    for (const tag of navigator.languages?.length ? navigator.languages : [navigator.language]) {
      const p = tag.slice(0, 2).toLowerCase();
      if (isLang(p)) { lang = p; break; }
    }
  }
  lang ??= 'en';
  setLang(lang);
  document.documentElement.lang = lang;
  return lang;
}

/** Save the choice and reload, so every screen is rebuilt in the new language. */
export function chooseLang(lang: Lang) {
  try { localStorage.setItem(STORE, lang); } catch { /* the reload still uses the browser language */ }
  location.reload();
}

/** Translate the static HTML: data-i18n (text) and data-i18n-aria (aria-label). */
export function applyStatic(root: ParentNode = document) {
  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n as Key); });
  root.querySelectorAll<HTMLElement>('[data-i18n-aria]').forEach(el => { el.setAttribute('aria-label', t(el.dataset.i18nAria as Key)); });
}
