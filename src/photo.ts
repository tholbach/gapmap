import exifr from 'exifr';
import { distanceM, nearbyFiles } from '../core/commons';
import { mountDescriptions } from './descriptions';
import type { Description } from '../core/languages';
import { localDay, pickCamera, sanitizePhoto, summarizeMetadata, wallClock, wallDate, type CameraInfo } from '../core/exif';
import { mountCategoryPicker } from './categories';
import { LICENCES, fileName } from '../core/upload';
import { creditHtml } from './credit';
import type { Item } from '../core/types';
import { t, tn, errText, type Key } from '../core/i18n';
import { linkExistingImage, type UploadProgress } from './api';
import { uploadProgress } from './progress';

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const WARN_M = 150;
/** Commons accepts much larger files, but a phone browser should not be asked to hold more than this in memory. */
const MAX_PHOTO_MB = 40;

export { LICENCES, fileName };

/** What the upload step will receive once login and upload are wired up. */
export interface PhotoDraft {
  /** The CLEANED image (identifying metadata removed). The original never leaves the device. */
  file: Blob; qid: string; title: string; licence: string;
  /** The description in one or more languages (never empty). */
  descriptions: Description[];
  lat: number | null; lon: number | null; takenAt: string | null;
  /** Where the location came from: the photo's own EXIF data, or the phone's GPS when the photo was taken. */
  locSource: 'exif' | 'device' | null;
  /** True only if the user chose to keep the camera position inside the file. */
  locationInFile: boolean;
  /** Final Commons categories: campaign-fixed plus the user's choices. Empty means use the "Uncategorized" template. */
  categories: string[];
  /** True when the user chose "I don't know a category". */
  uncategorized: boolean;
  /** True when the user wants the new file set as the Wikidata item's image (only done if the item has none). */
  setImage: boolean;
}

export interface NearbyOptions {
  /** Offer "link this photo to the item". Only for a signed-in person who may edit, and only for items without an image. */
  linkable?: boolean;
  /** Called after a photo was linked as the item's image. */
  onLinked?: (filename: string) => void;
}

/** Existing Commons photos near an item (also acts as the duplicate check). */
export async function mountNearby(el: HTMLElement, it: Item, opts: NearbyOptions = {}) {
  el.innerHTML = `<div class="hint">${t('nb.checking')}</div>`;
  try {
    const files = await nearbyFiles(it.lat, it.lon, 100);
    if (!files.length) { el.innerHTML = `<div class="hint">${t('nb.none')}</div>`; return; }
    el.innerHTML = `<div class="hint">${tn('nb.count', files.length, { plus: files.length >= 12 ? '+' : '' })}</div>
      <div class="thumbs">${files.map((f, i) => `<figure><a href="${esc(f.page)}" target="_blank" rel="noopener" title="${esc(f.title)} (${f.distance} m)"><img loading="lazy" src="${esc(f.thumb)}" alt="${esc(f.title)}"></a><figcaption>${creditHtml(f.credit, true)}</figcaption>${opts.linkable ? `<button class="link-btn" type="button" data-i="${i}" title="${esc(t('link.btnTitle'))}"><span aria-hidden="true">🔗</span> ${t('link.btn')}</button>` : ''}</figure>`).join('')}</div>
      <div class="link-box" hidden></div>`;
    if (!opts.linkable) return;
    const box = el.querySelector<HTMLElement>('.link-box')!;
    el.querySelectorAll<HTMLButtonElement>('.link-btn').forEach(b => b.addEventListener('click', () => confirmLink(box, it, files[+b.dataset.i!], opts)));
  } catch (e) {
    el.innerHTML = `<div class="hint">${t('nb.fail', { msg: esc(errText(e)) })}</div>`;
  }
}

/**
 * Linking somebody else's photo to the item is a public edit under the person's name, and a wrong match is easy to make
 * (a photo of the street is not a photo of the church). So it is never one tap: the person sees the photo large, reads
 * what will be written, and has to tick that they checked it before the button works.
 */
function confirmLink(box: HTMLElement, it: Item, f: { title: string; thumb: string; page: string }, opts: NearbyOptions) {
  box.hidden = false;
  box.innerHTML = `<h4>${t('link.title', { label: esc(it.label) })}</h4>
    <a href="${esc(f.page)}" target="_blank" rel="noopener"><img class="link-big" src="${esc(f.thumb)}" alt="${esc(f.title)}"></a>
    <p class="hint">${t('link.explain', { qid: esc(it.qid) })}</p>
    <label class="link-check"><input type="checkbox" id="lk-ok"> <span>${t('link.check', { label: esc(it.label) })}</span></label>
    <div class="link-actions"><button class="btn" id="lk-go" type="button" disabled>${t('link.confirm')}</button>
      <button class="btn alt" id="lk-no" type="button">${t('link.cancel')}</button></div><div id="lk-msg" class="hint" role="status"></div>`;
  box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  const ok = box.querySelector<HTMLInputElement>('#lk-ok')!, go = box.querySelector<HTMLButtonElement>('#lk-go')!, msg = box.querySelector<HTMLElement>('#lk-msg')!;
  ok.onchange = () => { go.disabled = !ok.checked; };
  box.querySelector<HTMLButtonElement>('#lk-no')!.onclick = () => { box.hidden = true; box.innerHTML = ''; };
  go.onclick = async () => {
    go.disabled = true; ok.disabled = true;
    try {
      const r = await linkExistingImage(it.qid, f.title);
      if (r.status === 'set') { msg.textContent = t('link.done'); box.querySelectorAll('button').forEach(b => { (b as HTMLButtonElement).disabled = true; }); opts.onLinked?.(f.title); }
      else { msg.textContent = t('link.has'); }
    } catch (e) {
      msg.textContent = t('link.failed', { reason: errText(e) });
      go.disabled = !ok.checked; ok.disabled = false;
    }
  };
}

type Pos = { lat: number; lon: number } | null;

/** One-shot GPS fix. Resolves to null if unavailable or denied; never throws. */
function devicePosition(): Promise<Pos> {
  return new Promise(res => {
    if (!navigator.geolocation) return res(null);
    navigator.geolocation.getCurrentPosition(
      p => res({ lat: p.coords.latitude, lon: p.coords.longitude }),
      () => res(null), { enableHighAccuracy: true, timeout: 8000, maximumAge: 15000 });
  });
}

/**
 * The take/pick photo flow. Everything stays on the device until the upload step (not wired yet).
 * Two entry points: "Take photo" opens the camera directly, "From gallery" opens the file picker.
 * Phones often strip GPS from camera photos, so for "Take photo" we also read the phone's position.
 */
export interface UploadOutcome { filename: string; url: string; /** What happened to the Wikidata image step, as a sentence for the user. */ note?: string }
export interface FlowOptions {
  /** Host name of the test wiki uploads go to, or null for the real Commons. Shown as a clear warning. */
  testSite?: string | null;
  onUploaded?: (o: UploadOutcome) => void;
}

export function mountPhotoFlow(el: HTMLElement, it: Item, onDraft?: (d: PhotoDraft, progress: (p: UploadProgress) => void) => Promise<UploadOutcome | void> | void, fixedCategories: string[] = [], opts: FlowOptions = {}) {
  el.innerHTML = `<div class="photo-actions"><button class="btn big" id="ph-cam" type="button">${t('photo.take')}</button>
    <button class="btn big gal" id="ph-gal" type="button">🖼 <span class="touch-only">${t('photo.gallery')}</span><span class="mouse-only">${t('photo.choose')}</span></button></div>
    <input type="file" id="ph-file-cam" accept="image/*" capture="environment" hidden>
    <input type="file" id="ph-file-gal" accept="image/*" hidden>
    <div id="ph-dist" class="hint"></div><div id="ph-form"></div>`;
  const cam = el.querySelector<HTMLInputElement>('#ph-file-cam')!;
  const gal = el.querySelector<HTMLInputElement>('#ph-file-gal')!;
  const form = el.querySelector<HTMLElement>('#ph-form')!;
  const distEl = el.querySelector<HTMLElement>('#ph-dist')!;

  let devicePos: Promise<Pos> = Promise.resolve(null);
  el.querySelector<HTMLButtonElement>('#ph-cam')!.onclick = () => {
    // Ask for the position right now, so it is close to the moment the photo is taken.
    devicePos = devicePosition();
    devicePos.then(p => {
      if (p) distEl.textContent = t('photo.youAre', { m: Math.round(distanceM(it, p)) });
    });
    cam.click();
  };
  el.querySelector<HTMLButtonElement>('#ph-gal')!.onclick = () => { devicePos = Promise.resolve(null); distEl.textContent = ''; gal.click(); };

  const handle = async (input: HTMLInputElement, fromCamera: boolean) => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    // Refuse what is clearly not a photo, or too big to handle safely on a phone, before reading a single byte of it.
    const looksLikeImage = file.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif|avif)$/i.test(file.name);
    if (!looksLikeImage) { form.innerHTML = `<div class="warn">${t('photo.notImage')}</div>`; return; }
    if (file.size > MAX_PHOTO_MB * 1024 * 1024) { form.innerHTML = `<div class="warn">${t('photo.tooBig', { mb: MAX_PHOTO_MB })}</div>`; return; }
    form.innerHTML = `<div class="hint">${t('photo.reading')}</div>`;
    let gps: { latitude: number; longitude: number } | undefined;
    let taken: string | null = null;                                  // "YYYY:MM:DD HH:MM:SS" as the camera wrote it
    let orientation: number | null = null;
    let camera: CameraInfo | null = null;
    let report = summarizeMetadata(null);
    try {
      gps = await exifr.gps(file) ?? undefined;
      orientation = (await exifr.orientation(file)) ?? null;
      const tags = await exifr.parse(file, { tiff: true, exif: true, gps: true, ifd1: true, xmp: true, iptc: true, makerNote: false, mergeOutput: true, reviveValues: false });
      taken = wallClock(tags?.DateTimeOriginal);
      camera = pickCamera(tags);
      report = summarizeMetadata(tags);
    } catch { /* no readable EXIF */ }

    let loc: Pos = gps ? { lat: gps.latitude, lon: gps.longitude } : null;
    let locSource: PhotoDraft['locSource'] = loc ? 'exif' : null;
    if (!loc && fromCamera) {
      loc = await devicePos;
      if (loc) locSource = 'device';
    }

    let geo = `<div class="hint">${t('photo.noLocation')}</div>`;
    if (loc) {
      const d = Math.round(distanceM(it, loc));
      const how = locSource === 'device' ? t('photo.fromPhone') : '';
      geo = d > WARN_M
        ? `<div class="warn">${t('photo.warnFar', { m: d, how })}</div>`
        : `<div class="ok">${t('photo.okNear', { m: d, how })}</div>`;
    }
    const day = taken ? wallDate(taken) : localDay(new Date(file.lastModified));
    const names = report.removed.map(k => t(k));
    const removedText = !names.length ? t('photo.privacyAll')
      : report.otherFields ? t('photo.privacyOther', { list: names.join(', '), n: report.otherFields }) : names.join(', ');
    const url = URL.createObjectURL(file);
    form.innerHTML = `${opts.testSite ? `<div class="warn testmode">${t('upload.test', { site: esc(opts.testSite) })}</div>` : ''}<img class="preview" src="${url}" alt="preview">${geo}
      <label>${t('photo.fileName')} <input type="text" id="ph-title" value="${esc(fileName(`${it.label} ${day}`))}"></label>
      <div id="ph-descs"></div>
      <div id="ph-cats"></div>
      <label>${t('photo.licence')} <select id="ph-lic">${LICENCES.map(l => `<option value="${l.id}">${t(l.label)}</option>`).join('')}</select></label>
      <details class="privacy"><summary>${t('photo.privacyTitle')}</summary><p>${t('photo.privacy', { what: removedText })}</p></details>
      <label class="check"><input type="checkbox" id="ph-loc" ${loc ? 'checked' : 'disabled'}> ${t('photo.loc')}</label>
      <label class="check"><input type="checkbox" id="ph-own"> ${t('photo.own')}</label>
      ${onDraft ? `<label class="check"><input type="checkbox" id="ph-wd" checked> ${t('upload.setImage')}</label>` : ''}
      <button class="btn" id="ph-go" type="button" disabled>${t('photo.upload')}</button>
      <button class="btn alt" id="ph-retake" type="button">${t(fromCamera ? 'photo.retake' : 'photo.another')}</button>
      <div id="ph-progress"></div>
      <div class="warn" id="ph-err" role="alert"></div>
      ${onDraft ? '' : `<div class="hint">${t('photo.notConnected')}</div>`}`;
    const go = form.querySelector<HTMLButtonElement>('#ph-go')!;
    const own = form.querySelector<HTMLInputElement>('#ph-own')!;
    const picker = mountCategoryPicker(form.querySelector<HTMLElement>('#ph-cats')!, it, fixedCategories, () => refresh(), taken ? Number(taken.slice(0, 4)) || undefined : undefined);
    const descs = mountDescriptions(form.querySelector<HTMLElement>('#ph-descs')!, it.label, () => refresh());
    const refresh = () => { go.disabled = !(own.checked && picker().valid && descs.valid() && onDraft); };
    own.onchange = refresh;
    form.querySelector<HTMLButtonElement>('#ph-retake')!.onclick = () => (fromCamera ? cam : gal).click();
    go.onclick = async () => {
      if (!onDraft) return;
      const withLoc = !!loc && form.querySelector<HTMLInputElement>('#ph-loc')!.checked;
      const err = form.querySelector<HTMLElement>('#ph-err')!;
      const label = go.textContent;
      err.textContent = '';
      go.disabled = true; go.textContent = t('upload.sending');          // one click, one upload
      const setImage = !!form.querySelector<HTMLInputElement>('#ph-wd')?.checked;
      // While it runs, nothing may swap the photo under its feet: not the retake button, not the two buttons on top.
      const others = el.querySelectorAll<HTMLButtonElement>('#ph-cam, #ph-gal, #ph-retake');
      others.forEach(b => { b.disabled = true; });
      const progress = uploadProgress(form.querySelector<HTMLElement>('#ph-progress')!, setImage);
      try {
        const clean = await sanitizePhoto(file, { orientation, takenAt: taken, location: withLoc ? loc : null, camera });
        const outcome = await onDraft({
          file: clean, qid: it.qid, title: fileName(form.querySelector<HTMLInputElement>('#ph-title')!.value),
          descriptions: descs.values(),
          licence: form.querySelector<HTMLSelectElement>('#ph-lic')!.value,
          // The position is used on this device to check the photo. It only goes anywhere if the user opted in.
          lat: withLoc ? loc!.lat : null, lon: withLoc ? loc!.lon : null,
          takenAt: taken ? wallDate(taken) : null, locSource: withLoc ? locSource : null, locationInFile: withLoc,
          categories: [...fixedCategories, ...picker().chosen], uncategorized: picker().unknown,
          setImage,
        }, progress.update);
        progress.end(); others.forEach(b => { b.disabled = false; });
        if (outcome) {
          form.innerHTML = `<div class="done-card"><div class="done-title">✅ ${t('upload.done')}</div>${outcome.note ? `<p class="done-note">${esc(outcome.note)}</p>` : ''}
            <a class="btn" href="${esc(outcome.url)}" target="_blank" rel="noopener">${t('upload.view')}</a></div>`;
          form.querySelector('.done-card')?.scrollIntoView({ block: 'center', behavior: 'smooth' });      // the form was long: bring the result into view
          opts.onUploaded?.(outcome);
          return;
        }
      } catch (e) {
        err.textContent = errText(e);
      }
      progress.end(); others.forEach(b => { b.disabled = false; });
      go.textContent = label; refresh();
    };
  };
  cam.onchange = () => handle(cam, true);
  gal.onchange = () => handle(gal, false);
}
