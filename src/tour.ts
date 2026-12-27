import { commonsFilePage, commonsThumb, fileCredit } from '../core/commons';
import { t, type Key } from '../core/i18n';
import { creditFallbackHtml, creditHtml } from './credit';

/** A free photo for each of the first cards, credited like every Commons image. */
const PHOTOS = ['Panorámica Otoño Alcázar de Segovia.jpg', 'Castillo de Loarre 2.jpg', 'Mont St Michel 3, Brittany, France - July 2011.jpg'];
const INTRO = PHOTOS.length;
/** Where to create the Wikimedia account that uploading needs. */
const SIGN_UP = 'https://commons.wikimedia.org/wiki/Special:CreateAccount';

interface Step {
  title: Key;
  text: Key;
  /** What to point at, most specific first. A step without one is a plain card. */
  target?: string[];
  /** Light all targets together instead of only the first one that exists. */
  together?: boolean;
  /** An outside page worth offering on this step. */
  link?: { href: string; text: Key };
  /** Bring the app into the state the step talks about. */
  before?: () => void;
}

export interface TourHooks {
  /** Open the nearest place that needs a photo. False if there is none to show. */
  openPlace: () => boolean;
  closePlace: () => void;
}

let running: HTMLDialogElement | null = null;
export const closeTour = () => running?.close();

/**
 * The guided tour: a few cards on why this exists, then the controls one by one, each one lit up on the real screen.
 * A modal dialog, so the keyboard stays inside and Escape ends it. Positions are set from code, which the Content
 * Security Policy allows (style attributes in markup it would not).
 */
export function startTour(hooks: TourHooks) {
  closeTour();
  let place = false;
  const open = () => { place = hooks.openPlace(); };
  const steps: Step[] = [
    { title: 'tour.why1.title', text: 'tour.why1.text' },
    { title: 'tour.why2.title', text: 'tour.why2.text' },
    { title: 'tour.why3.title', text: 'tour.why3.text' },
    { title: 'tour.pins.title', text: 'tour.pins.text', target: ['#filters'], before: hooks.closePlace },
    { title: 'tour.gap.title', text: 'tour.gap.text', target: ['#nearby-btn', '#gap-btn'], together: true, before: hooks.closePlace },
    { title: 'tour.where.title', text: 'tour.where.text', target: ['#search-btn', '#locate'], together: true, before: hooks.closePlace },
    { title: 'tour.place.title', text: 'tour.place.text', target: ['#sheet .photo-actions', '#sheet'], before: open },
    { title: 'tour.upload.title', text: 'tour.upload.text', link: { href: SIGN_UP, text: 'tour.signup' } },
    { title: 'tour.menu.title', text: 'tour.menu.text', target: ['#menu'], before: hooks.closePlace },
  ];

  const d = document.createElement('dialog');
  d.id = 'tour';
  d.setAttribute('aria-labelledby', 'tour-title');
  d.innerHTML = '<div class="tour-spot" hidden></div><div class="tour-card"></div>';
  document.body.appendChild(d);
  running = d;
  const spot = d.querySelector<HTMLElement>('.tour-spot')!, card = d.querySelector<HTMLElement>('.tour-card')!;
  let i = 0;

  /** Put the light on the target and the card beside it: below if the target is in the upper half, else above. */
  const position = () => {
    const step = steps[i];
    const rects = (step.target ?? []).map(sel => document.querySelector<HTMLElement>(sel)).filter((e): e is HTMLElement => !!e && e.getClientRects().length > 0)
      .map(e => e.getBoundingClientRect());
    const lit = step.together ? rects : rects.slice(0, 1);
    spot.hidden = !lit.length;
    d.classList.toggle('plain', !lit.length);
    card.style.top = card.style.bottom = '';
    if (!lit.length) return;
    const left = Math.min(...lit.map(r => r.left)) - 6, top = Math.min(...lit.map(r => r.top)) - 6;
    const right = Math.max(...lit.map(r => r.right)) + 6, bottom = Math.max(...lit.map(r => r.bottom)) + 6;
    Object.assign(spot.style, { left: `${left}px`, top: `${top}px`, width: `${right - left}px`, height: `${bottom - top}px` });
    if ((top + bottom) / 2 < innerHeight / 2) card.style.top = `${Math.min(bottom + 12, innerHeight - card.offsetHeight - 12)}px`;
    else card.style.bottom = `${Math.min(innerHeight - top + 12, innerHeight - card.offsetHeight - 12)}px`;
  };

  const show = () => {
    const step = steps[i];
    step.before?.();
    const intro = i < INTRO, last = i === steps.length - 1;
    const photo = PHOTOS[i];
    const text = step.title === 'tour.place.title' && !place ? t('tour.place.none') : t(step.text);
    card.innerHTML = `${intro ? `<figure class="tour-photo"><img src="${commonsThumb(photo, 640)}" alt=""><figcaption>${creditFallbackHtml(commonsFilePage(photo))}</figcaption></figure>` : ''}
      <h2 id="tour-title">${t(step.title)}</h2><p>${text}</p>
      ${step.link ? `<a class="btn alt tour-link" href="${step.link.href}" target="_blank" rel="noopener">${t(step.link.text)}</a>` : ''}
      <div class="tour-nav">
        <button type="button" class="linkbtn" data-do="end">${t('tour.end')}</button>
        <span class="tour-count">${i + 1} / ${steps.length}</span>
        ${i > 0 ? `<button type="button" class="btn alt" data-do="back">${t('tour.back')}</button>` : ''}
        <button type="button" class="btn" data-do="next">${t(last ? 'tour.done' : 'tour.next')}</button>
      </div>
      ${intro ? `<button type="button" class="linkbtn tour-skip" data-do="skip">${t('tour.skip')}</button>` : ''}`;
    if (intro) {
      const at = i;                                          // the answer may arrive after the next card is shown
      fileCredit(photo).then(c => { const f = card.querySelector('figcaption'); if (c && f && at === i) f.innerHTML = creditHtml(c, true); }).catch(() => { /* the link stays */ });
    }
    position();
    requestAnimationFrame(position);                       // once more when a freshly opened panel has its size
    card.querySelector<HTMLButtonElement>('[data-do=next]')!.focus();
  };

  card.addEventListener('click', e => {
    const what = (e.target as HTMLElement).closest<HTMLElement>('[data-do]')?.dataset.do;
    if (what === 'end' || (what === 'next' && i === steps.length - 1)) return d.close();
    if (what === 'next') i++;
    else if (what === 'back') i--;
    else if (what === 'skip') i = INTRO;
    else return;
    show();
  });
  // A place's panel slides in and fills as answers arrive: keep the light on it.
  const follow = window.setInterval(position, 300);
  addEventListener('resize', position);
  d.addEventListener('close', () => {
    clearInterval(follow);
    removeEventListener('resize', position);
    hooks.closePlace();
    d.remove();
    if (running === d) running = null;
  });
  d.showModal();
  show();
}
