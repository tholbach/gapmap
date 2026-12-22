import type * as maplibregl from 'maplibre-gl';
import * as api from './api';
import { IMAGE_PROPS, type Campaign } from '../core/types';
import { propLabel } from '../core/sparql';
import { confirmDialog } from './dialog';
import { mountCoverPicker } from './cover';
import { errText, t, tn } from '../core/i18n';
import { checkUserQuery } from '../core/validate';
import { presets, isPreset, buildQuery, explainQuery, suggestSlug, suggestTitle, searchEntities, type Entity } from '../core/builder';

const EXAMPLE = `SELECT ?item WHERE {
  ?item wdt:P31 wd:Q39614.     # instance of: cemetery
  ?item wdt:P131* wd:Q5739.    # located in: Castilla y León
} LIMIT 2000`;   // technical example, same in every language

const el = () => document.getElementById('editor') as HTMLElement;
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export function closeEditor() { el().hidden = true; el().innerHTML = ''; }

export function openEditor(o: { map: maplibregl.Map; campaign: Campaign | null; user: string; onSaved: (slug: string) => void }) {
  const c = o.campaign;
  const e = el();
  e.hidden = false;
  e.dataset.mode = c ? 'advanced' : 'easy';
  e.innerHTML = `
    <div class="ed-wrap">
    <h2>${t(c ? 'title.edit' : 'title.new')}</h2>
    ${c ? '' : `<p class="lead">${t('ed.lead')}</p>
    <div class="modes" role="radiogroup">
      <button type="button" class="mode on" data-mode="easy" role="radio" aria-checked="true">
        <span class="mode-ico">✨</span><b>${t('ed.mode.easy')}</b>
        <span>${t('ed.mode.easy.desc')}</span></button>
      <button type="button" class="mode" data-mode="advanced" role="radio" aria-checked="false">
        <span class="mode-ico">⌨️</span><b>${t('ed.mode.adv')}</b>
        <span>${t('ed.mode.adv.desc')}</span></button>
    </div>`}

    <section class="card">
      <h3><span class="num">1</span> ${t('ed.s1')}</h3>
      <div class="guided easy-only">
        <label>${t('ed.g.what')}</label>
        <div class="chips" id="g-kinds">${presets().map(k => `<button type="button" class="chip" data-id="${k.id}">${esc(k.label)}</button>`).join('')}</div>
        <input type="text" id="g-kq" placeholder="${t('ed.g.otherPh')}" autocomplete="off">
        <div class="results" id="g-kres"></div>
        <label>${t('ed.g.where')}</label>
        <input type="text" id="g-aq" placeholder="${t('ed.g.wherePh')}" autocomplete="off">
        <div class="results" id="g-ares"></div>
        <div id="g-area" class="area-pick" hidden></div>
        <p class="hint">${t('ed.g.hint')}</p>
        <div id="g-explain" class="explain" hidden></div>
      </div>
      <details id="f-adv" class="query-box" ${c ? 'open' : ''}>
        <summary class="easy-only">${t('ed.g.seeQuery')}</summary>
        <label class="adv-only">${t('ed.sparql.label')}
          <span class="hint">${t('ed.sparql.hint')}</span></label>
        <textarea id="f-sparql" spellcheck="false">${esc(c?.sparql ?? EXAMPLE)}</textarea>
      </details>
      <div class="problems" id="f-problems"></div>
      <div class="row"><button class="btn alt" id="f-test" type="button">${t('ed.test')}</button> <span id="f-testres" class="hint"></span></div>
    </section>

    <section class="card">
      <h3><span class="num">2</span> ${t('ed.s2')}</h3>
      <label>${t('ed.title')} <input type="text" id="f-title" maxlength="100" value="${esc(c?.title ?? '')}"></label>
      <label>${t('ed.webaddr')} <span class="hint">${location.host}/c/<b id="f-slug-prev">${esc(c?.slug ?? '...')}</b></span>
        <input type="text" id="f-slug" maxlength="40" value="${esc(c?.slug ?? '')}" ${c ? 'disabled' : ''}></label>
      <div id="f-slugmsg" class="slugmsg" aria-live="polite"></div>
      <label>${t('ed.desc')} <span class="hint">${t('ed.optional')}</span> <input type="text" id="f-desc" maxlength="1000" value="${esc(c?.description ?? '')}"></label>
      <label>${t('cover.label')} <span class="hint">${t('cover.hint')}</span></label>
      <div id="f-cover" class="coverfield"></div>
    </section>

    <section class="card">
      <h3><span class="num">3</span> ${t('ed.s3')}</h3>
      <p class="hint">${t('ed.s3.hint')}</p>
      <div class="checks">${IMAGE_PROPS.map(p => `<label><input type="checkbox" value="${p.id}" ${(c?.props ?? ['P18']).includes(p.id) ? 'checked' : ''}> ${propLabel(p.id)} <span class="hint">(${p.id})</span></label>`).join('')}</div>
    </section>

    <section class="card">
      <h3><span class="num">4</span> ${t('ed.s4')}</h3>
      <p class="hint">${t('ed.s4.hint')}</p>
      <div class="choice" role="radiogroup">
        <label class="opt"><input type="radio" name="f-startmode" value="data" ${(c?.startMode ?? 'data') === 'data' ? 'checked' : ''}>
          <span><b>${t('ed.start.data')}</b><span class="hint">${t('ed.start.data.hint')}</span></span></label>
        <label class="opt"><input type="radio" name="f-startmode" value="view" ${c?.startMode === 'view' ? 'checked' : ''}>
          <span><b>${t('ed.start.view')}</b><span class="hint">${t('ed.start.view.hint')}</span></span></label>
      </div>
      <div class="row" id="f-viewrow"><button class="btn alt" id="f-start" type="button">${t('ed.useView')}</button> <span id="f-startres" class="hint"></span></div>
    </section>

    <details class="card more" ${c?.categories?.length ? 'open' : ''}>
      <summary>${t('ed.more')}</summary>
      <label>${t('ed.cats.label')} <span class="hint">${t('ed.cats.hint')}</span>
        <textarea id="f-cats" class="short" spellcheck="false" placeholder="${esc(t('ed.cats.ph'))}">${esc((c?.categories ?? []).join('\n'))}</textarea></label>
      <p class="hint">${t('ed.cats.hint2')}</p>
      <div id="f-catsmsg" class="hint"></div>
    </details>

    <div class="actions">
      <button class="btn" id="f-save" type="button">${t('ed.save')}</button>
      ${c ? `<button class="btn alt danger-alt" id="f-del" type="button">${t('ed.delete')}</button>` : ''}
    </div>
    <div class="problems" id="f-err"></div>
    <div class="spacer"></div>
    </div>`;

  e.querySelectorAll<HTMLElement>('.mode').forEach(b => {
    b.onclick = () => {
      e.dataset.mode = b.dataset.mode;
      e.querySelectorAll<HTMLElement>('.mode').forEach(x => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-checked', String(on)); });
      (e.querySelector('#f-adv') as HTMLDetailsElement).open = b.dataset.mode === 'advanced';
    };
  });

  const $ = <T extends HTMLElement>(id: string) => e.querySelector('#' + id) as T;
  let start = c?.start ?? null;
  let startMode: 'data' | 'view' = c?.startMode ?? 'data';
  const viewRow = $('f-viewrow');
  const syncMode = () => { viewRow.hidden = startMode !== 'view'; };
  e.querySelectorAll<HTMLInputElement>('input[name=f-startmode]').forEach(r => r.addEventListener('change', () => { if (r.checked) { startMode = r.value as 'data' | 'view'; syncMode(); } }));
  syncMode();
  let cover: string | null = c?.cover ?? null;
  mountCoverPicker($('f-cover'), cover, v => { cover = v; });
  const showStart = () => ($('f-startres').textContent = start ? ` ${start.lat.toFixed(4)}, ${start.lon.toFixed(4)} (zoom ${start.zoom.toFixed(0)})` : ' ' + t('ed.notSet'));
  showStart();
  $('f-start').onclick = () => {
    const ctr = o.map.getCenter();
    start = { lat: +ctr.lat.toFixed(5), lon: +ctr.lng.toFixed(5), zoom: +o.map.getZoom().toFixed(1) };
    showStart();
  };
  const slugIn = $<HTMLInputElement>('f-slug');
  const catsIn = $<HTMLTextAreaElement>('f-cats');
  const cats = () => catsIn.value.split('\n').map(x => x.trim().replace(/^Category:/i, '')).filter(Boolean);
  const catsMsg = () => { const n = cats().length; $('f-catsmsg').textContent = n ? tn('ed.cats.count', n, { list: cats().join(' | ') }) : ''; };
  catsIn.oninput = catsMsg; catsMsg();

  // Live check whether the web address is already taken (new campaigns only).
  let slugTimer: number | undefined, slugSeq = 0, slugBusy = false;
  const slugMsg = $('f-slugmsg');
  const checkSlug = () => {
    clearTimeout(slugTimer);
    const v = slugIn.value.trim(), my = ++slugSeq;
    slugBusy = false; slugMsg.className = 'slugmsg'; slugMsg.textContent = '';
    if (c || !v) return;
    if (!/^[A-Za-z0-9_-]{3,40}$/.test(v)) { slugMsg.textContent = t('ed.slug.bad'); slugMsg.classList.add('warn'); return; }
    slugTimer = window.setTimeout(async () => {
      try {
        const takenBy = await api.slugTaken(v);
        if (my !== slugSeq) return;
        if (takenBy) { slugMsg.textContent = t('ed.slug.taken', { slug: v, title: takenBy }); slugMsg.classList.add('warn'); slugBusy = true; }
        else { slugMsg.textContent = t('ed.slug.free'); slugMsg.classList.add('ok'); }
      } catch { /* the server check on save still applies */ }
    }, 350);
  };
  slugIn.oninput = () => { $('f-slug-prev').textContent = slugIn.value || '...'; checkSlug(); };
  const sparql = $<HTMLTextAreaElement>('f-sparql');
  if (!c) wireGuided(e, sparql, $<HTMLInputElement>('f-title'), slugIn, () => check());
  function check() { const r = checkUserQuery(sparql.value); $('f-problems').innerHTML = [...r.problems, ...r.tips].map(esc).join(' '); }
  sparql.oninput = check; check();
  const props = () => [...e.querySelectorAll<HTMLInputElement>('.checks input:checked')].map(i => i.value);

  $('f-test').onclick = async () => {
    const res = $('f-testres');
    const chk = checkUserQuery(sparql.value);
    if (!chk.ok) return (res.textContent = chk.problems[0] ?? '');
    res.textContent = t('ed.running');
    try {
      const r = await api.testQuery(sparql.value, props());
      res.textContent = t('ed.testResult', { items: r.items, missing: r.missing });
    } catch (err) { res.textContent = errText(err); }
  };

  $('f-save').onclick = async () => {
    const err = $('f-err'); err.textContent = '';
    if (slugBusy) { err.textContent = t('ed.slug.takenSave'); return; }
    if (startMode === 'view' && !start) { err.textContent = t('ed.needStart'); return; }
    // "Show all places" needs no view from the organizer; the server fills in the middle of the data when the query runs.
    const ctr = o.map.getCenter();
    const placeholder = { lat: +ctr.lat.toFixed(5), lon: +ctr.lng.toFixed(5), zoom: +o.map.getZoom().toFixed(1) };
    const camp: Campaign = {
      slug: c?.slug ?? slugIn.value.trim(), title: $<HTMLInputElement>('f-title').value.trim(),
      description: $<HTMLInputElement>('f-desc').value.trim(), sparql: sparql.value, props: props(), start: start ?? placeholder, startMode,
      categories: cats(),
      ...(cover ? { cover } : {}),
    };
    const btn = $<HTMLButtonElement>('f-save');
    btn.disabled = true; btn.textContent = t('ed.testingSave');
    try { await api.saveCampaign(camp, !c); o.onSaved(camp.slug); }
    catch (x) { err.textContent = errText(x); btn.disabled = false; btn.textContent = t('ed.save'); }
  };
  if (c) $('f-del').onclick = async () => {
    if (!await confirmDialog(t('delete.campaign', { title: c.title }), t('dialog.delete'))) return;
    try { await api.deleteCampaign(c.slug); o.onSaved(''); location.href = '/'; } catch (x) { $('f-err').textContent = errText(x); }
  };
}

/** Guided mode: pick kinds + a place, the SPARQL (and a suggested title and URL name) are generated. */
function wireGuided(e: HTMLElement, sparql: HTMLTextAreaElement, title: HTMLInputElement, slug: HTMLInputElement, recheck: () => void) {
  const q = <T extends HTMLElement>(id: string) => e.querySelector('#' + id) as T;
  const classes = new Map<string, Entity>();
  let area: Entity | null = null;
  let titleTouched = false, slugTouched = false;
  title.addEventListener('input', () => (titleTouched = true));
  let setting = false;
  slug.addEventListener('input', () => { if (!setting) slugTouched = true; });

  const update = () => {
    const b = { classes: [...classes.values()], area };
    const query = buildQuery(b);
    const ex = q('g-explain');
    ex.hidden = !query;
    ex.textContent = explainQuery(b);
    if (!query) return;
    sparql.value = query; recheck();
    if (!titleTouched) title.value = suggestTitle(b);
    if (!slugTouched) { slug.value = suggestSlug(b); q('f-slug-prev').textContent = slug.value || '...'; setting = true; slug.dispatchEvent(new Event('input')); setting = false; }
  };
  const syncChips = () => e.querySelectorAll<HTMLElement>('#g-kinds .chip').forEach(b => b.classList.toggle('on', classes.has(b.dataset.id!)));
  e.querySelectorAll<HTMLElement>('#g-kinds .chip').forEach(b => {
    b.onclick = () => {
      const id = b.dataset.id!;
      if (classes.has(id)) classes.delete(id); else classes.set(id, presets().find(p => p.id === id)!);
      syncChips(); update();
    };
  });

  const search = (inputId: string, resId: string, onPick: (x: Entity) => void) => {
    const input = q<HTMLInputElement>(inputId), res = q(resId);
    let timer: number | undefined, seq = 0;
    input.oninput = () => {
      clearTimeout(timer);
      const my = ++seq;
      timer = window.setTimeout(async () => {
        try {
          const list = await searchEntities(input.value);
          if (my !== seq) return;
          res.innerHTML = list.length ? '' : input.value.trim().length > 1 ? `<span class="hint">${t('ed.g.nothing')}</span>` : '';
          for (const x of list) {
            const b = document.createElement('button');
            b.type = 'button'; b.className = 'result';
            b.innerHTML = `<b>${esc(x.label)}</b> <span class="hint">${esc(x.description)}</span>`;
            b.onclick = () => { onPick(x); input.value = ''; res.innerHTML = ''; };
            res.appendChild(b);
          }
        } catch (err) { res.textContent = errText(err); }
      }, 300);
    };
  };

  search('g-kq', 'g-kres', x => {
    classes.set(x.id, x);
    if (!isPreset(x.id)) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'chip'; b.dataset.id = x.id; b.textContent = x.label;
      b.onclick = () => { classes.has(x.id) ? classes.delete(x.id) : classes.set(x.id, x); syncChips(); update(); };
      q('g-kinds').appendChild(b);
    }
    syncChips(); update();
  });
  search('g-aq', 'g-ares', x => {
    area = x;
    const ap = q('g-area'); ap.hidden = false; ap.textContent = `📍 ${x.label}${x.description ? ' (' + x.description + ')' : ''}`;
    update();
  });
}
