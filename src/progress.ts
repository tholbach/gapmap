import type { UploadProgress } from './api';
import { t, type Key } from '../core/i18n';

/**
 * The panel shown while a photo is uploaded: the steps, the one in progress, and a bar. The bar fills only while the
 * photo is being sent, where the amount is known; in the other steps it just keeps moving.
 */
export function uploadProgress(el: HTMLElement, setImage: boolean) {
  const steps = ['prepare', 'send', 'commons', ...(setImage ? ['wikidata'] : [])];
  el.innerHTML = `<div class="up">
    <ol class="up-steps" aria-live="polite">${steps.map(s => `<li data-step="${s}"><span class="up-mark" aria-hidden="true"></span><span>${t(`upload.step.${s}` as Key)}</span><span class="up-pct"></span></li>`).join('')}</ol>
    <div class="up-bar" role="progressbar" aria-label="${t('upload.sending')}" aria-valuemin="0" aria-valuemax="100"><i></i></div>
    <p>${t('upload.keepOpen')}</p></div>`;
  const bar = el.querySelector<HTMLElement>('.up-bar')!, fill = bar.querySelector<HTMLElement>('i')!;
  const pct = el.querySelector<HTMLElement>('[data-step="send"] .up-pct')!;

  const show = (step: string, fraction?: number) => {
    const now = steps.indexOf(step);
    el.querySelectorAll('li').forEach((li, i) => { li.className = i < now ? 'done' : i === now ? 'now' : ''; });
    const known = fraction !== undefined;
    const n = known ? Math.round(fraction * 100) : 0;
    bar.classList.toggle('busy', !known);
    fill.style.width = known ? `${n}%` : '';
    pct.textContent = known ? `${n} %` : '';
    if (known) bar.setAttribute('aria-valuenow', String(n)); else bar.removeAttribute('aria-valuenow');
  };
  // Closing or reloading the page now would leave the person not knowing whether the photo arrived.
  const stay = (e: BeforeUnloadEvent) => e.preventDefault();
  addEventListener('beforeunload', stay);
  show('prepare');
  el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });

  return {
    update: (p: UploadProgress) => show(p.step, p.step === 'send' ? p.sent : undefined),
    end: () => { removeEventListener('beforeunload', stay); el.innerHTML = ''; },
  };
}
