import type * as maplibregl from 'maplibre-gl';
import * as api from './api';
import { IMAGE_PROPS, type Campaign } from '../core/types';
import { propLabel } from '../core/sparql';
import { confirmDialog } from './dialog';
import { mountCoverPicker } from './cover';
import { errText, t, tn, type Key } from '../core/i18n';
import { CAMPAIGN_PREFIXES, type CampaignPrefix } from '../core/links';
import { checkUserQuery } from '../core/validate';
import { presets, isPreset, buildQuery, explainQuery, suggestSlug, suggestTitle, searchEntities, englishName, type Entity } from '../core/builder';

const EXAMPLE = `SELECT ?item WHERE {
  ?item wdt:P31 wd:Q39614.     # instance of: cemetery
  ?item wdt:P131* wd:Q5739.    # located in: Castilla y León
} LIMIT 2000`;   // technical example, same in every language

const el = () => document.getElementById('editor') as HTMLElement;
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export function closeEditor() { el().hidden = true; el().innerHTML = ''; }

export function openEditor(o: { map: maplibregl.Map; campaign: Campaign | null; user: string; onSaved: (slug: string, prefix?: CampaignPrefix) => void }) {
  /** New campaigns start with "of" (it reads best); an existing campaign keeps the word it has (none means c). */
  const startPrefix: CampaignPrefix = o.campaign ? o.campaign.prefix ?? 'c' : 'of';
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
      <label>${t('ed.webaddr')} <span class="hint">${t('ed.slug.hint')}</span>
        <input type="text" id="f-slug" maxlength="40" value="${esc(c?.slug ?? '')}" ${c ? 'disabled' : ''}></label>
      <div id="f-slugmsg" class="slugmsg" aria-live="polite"></div>
      <div class="prefix-pick"><b>${t('ed.prefix')}</b><div class="hint">${t('ed.prefix.hint')}</div>
        <div class="chips" id="f-prefix" role="radiogroup" aria-label="${esc(t('ed.prefix'))}">${CAMPAIGN_PREFIXES.map(p => `<button type="button" class="chip ${(startPrefix) === p ? 'on' : ''}" role="radio" aria-checked="${(startPrefix) === p}" data-p="${p}">${p}</button>`).join('')}</div>
        <div class="addr-preview" aria-live="polite"><span class="addr-label">${t('ed.addr.yours')}</span>
          <code>${location.host}/<b id="f-prefix-prev">${startPrefix}</b>/<b id="f-slug-prev">${esc(c?.slug ?? '...')}</b></code>
          <div class="hint" id="f-prefix-ex"></div></div></div>
      <label>${t('ed.desc')} <span class="hint">${t('ed.optional')}</span> <input type="text" id="f-desc" maxlength="1000" value="${esc(c?.description ?? '')}"></label>
      <div class="hint">${t('ed.descHint')} <span id="f-desc-n"></span></div>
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

    <section class="card">
      <h3><span class="num">5</span> ${t('ed.s5')}</h3>
      <div class="choice" role="radiogroup" aria-label="${esc(t('ed.s5'))}">
        <label class="opt"><input type="radio" name="f-visibility" value="public" ${c?.visibility === 'unlisted' ? '' : 'checked'}>
          <span><b>${t('ed.vis.public')}</b><span class="hint">${t('ed.vis.public.hint')}</span></span></label>
        <label class="opt"><input type="radio" name="f-visibility" value="unlisted" ${c?.visibility === 'unlisted' ? 'checked' : ''}>
          <span><b>${t('ed.vis.unlisted')}</b><span class="hint">${t('ed.vis.unlisted.hint')}</span></span></label>
      </div>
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
  let visibility: 'public' | 'unlisted' = c?.visibility === 'unlisted' ? 'unlisted' : 'public';
  e.querySelectorAll<HTMLInputElement>('input[name=f-visibility]').forEach(r => r.addEventListener('change', () => { if (r.checked) visibility = r.value as 'public' | 'unlisted'; }));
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
  let prefix: CampaignPrefix = startPrefix;
  /** The address as it will be, and how it reads as a sentence. */
  const paintAddress = () => {
    const name = slugIn.value.trim() || '...';
    $('f-prefix-prev').textContent = prefix; $('f-slug-prev').textContent = name;
    const host = location.hostname.replace(/\./g, ' ');
    $('f-prefix-ex').textContent = prefix === 'c' ? t('ed.prefix.neutral') : t('ed.prefix.reads', { text: `${host} ${prefix} ${name.replace(/[-_]+/g, ' ')}` });
  };
  let resuggest: () => void = () => {};
  $('f-prefix').querySelectorAll<HTMLButtonElement>('.chip').forEach(b => b.addEventListener('click', () => {
    prefix = b.dataset.p as CampaignPrefix;
    $('f-prefix').querySelectorAll<HTMLButtonElement>('.chip').forEach(x => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-checked', String(on)); });
    resuggest();                                           // a suggested name follows the opening word; a name the person typed stays
    paintAddress();
  }));
  slugIn.oninput = () => { paintAddress(); checkSlug(); };
  paintAddress();
  const sparql = $<HTMLTextAreaElement>('f-sparql');
  const desc = $<HTMLInputElement>('f-desc');
  const countDesc = () => { $('f-desc-n').textContent = `${desc.value.length} / 160`; };
  desc.addEventListener('input', countDesc);
  countDesc();
  if (!c) resuggest = wireGuided(e, sparql, $<HTMLInputElement>('f-title'), slugIn, () => { check(); scheduleAuto(1500); }, () => prefix);
  function check() { const r = checkUserQuery(sparql.value); $('f-problems').innerHTML = [...r.problems, ...r.tips].map(esc).join(' '); }
  sparql.oninput = () => { check(); scheduleAuto(3000); }; check();
  const props = () => [...e.querySelectorAll<HTMLInputElement>('.checks input:checked')].map(i => i.value);

  // ---- testing the query: by hand, and by itself shortly after the query stops changing
  const resEl = $('f-testres'), testBtn = $<HTMLButtonElement>('f-test');
  const fingerprint = () => JSON.stringify([sparql.value.trim(), [...props()].sort()]);
  let testSeq = 0, testCtl: AbortController | null = null, autoTimer: number | undefined, tick: number | undefined;
  let tested = '';                 // the query that was checked successfully
  let slowAt = '';                 // the query for which Wikidata was too slow to check: saving it anyway is then offered
  const wait = (s: number) => new Promise<void>(r => setTimeout(r, s * 1000));

  async function runTest(auto: boolean, attempt = 0): Promise<void> {
    const chk = checkUserQuery(sparql.value);
    if (!chk.ok) { if (!auto) resEl.textContent = chk.problems[0] ?? ''; return; }
    const my = ++testSeq, fp = fingerprint();
    testCtl?.abort(); testCtl = new AbortController();
    clearInterval(tick);
    // a spinner and the seconds that have passed: Wikidata can take up to a minute, and the button must not be pressed twice
    testBtn.disabled = true;
    const began = Date.now();
    resEl.innerHTML = `<span class="spin" aria-hidden="true"></span>${esc(t(attempt ? 'ed.waiting' : auto ? 'ed.checking' : 'ed.running'))} <span id="f-secs">0 s</span>`;
    tick = window.setInterval(() => { const el = document.getElementById('f-secs'); if (el) el.textContent = `${Math.round((Date.now() - began) / 1000)} s`; }, 1000);
    try {
      const r = await api.testQuery(sparql.value, props(), testCtl.signal);
      if (my !== testSeq) return;
      tested = fp; slowAt = '';
      resEl.textContent = t('ed.testResult', { items: r.items, missing: r.missing });
    } catch (err) {
      if (my !== testSeq || (err as Error).name === 'AbortError') return;             // a newer check took over
      if (err instanceof api.ApiError && err.body.busy && attempt < 4) { clearInterval(tick); resEl.innerHTML = `<span class="spin" aria-hidden="true"></span>${esc(t('ed.waiting'))}`; await wait(err.body.retryAfter ?? 5); if (my === testSeq) return runTest(auto, attempt + 1); return; }
      if (err instanceof api.ApiError && err.body.retryable) { slowAt = fp; resEl.textContent = t('ed.slowWikidata'); }
      else resEl.textContent = errText(err);
    } finally {
      if (my === testSeq) { clearInterval(tick); testBtn.disabled = false; }
    }
  }
  /** Check the query by itself once it has been left alone for a moment (not while it is the saved one, or already checked). */
  function scheduleAuto(ms: number) {
    clearTimeout(autoTimer);
    if (c && sparql.value === c.sparql && JSON.stringify([...props()].sort()) === JSON.stringify([...c.props].sort())) return;
    if (!checkUserQuery(sparql.value).ok || !props().length) return;
    autoTimer = window.setTimeout(() => { if (fingerprint() !== tested) void runTest(true); }, ms);
  }
  testBtn.onclick = () => { clearTimeout(autoTimer); void runTest(false); };
  e.querySelectorAll<HTMLInputElement>('.checks input').forEach(i => i.addEventListener('change', () => scheduleAuto(1500)));

  /** Save. The server reuses the check that already ran, so this is quick when the query was tested. */
  async function save(unverified = false, attempt = 0): Promise<void> {
    const err = $('f-err'); err.textContent = '';
    if (slugBusy) { err.textContent = t('ed.slug.takenSave'); return; }
    if (startMode === 'view' && !start) { err.textContent = t('ed.needStart'); return; }
    // "Show all places" needs no view from the organizer; the server fills in the middle of the data when the query runs.
    const ctr = o.map.getCenter();
    const placeholder = { lat: +ctr.lat.toFixed(5), lon: +ctr.lng.toFixed(5), zoom: +o.map.getZoom().toFixed(1) };
    const camp: Campaign = {
      slug: c?.slug ?? slugIn.value.trim(), prefix, title: $<HTMLInputElement>('f-title').value.trim(),
      description: $<HTMLInputElement>('f-desc').value.trim(), sparql: sparql.value, props: props(), start: start ?? placeholder, startMode,
      ...(visibility === 'unlisted' ? { visibility } : {}),
      categories: cats(),
      ...(cover ? { cover } : {}),
    };
    const btn = $<HTMLButtonElement>('f-save');
    btn.disabled = true; btn.innerHTML = `<span class="spin" aria-hidden="true"></span>${esc(t(attempt ? 'ed.waiting' : 'ed.testingSave'))}`;
    try { await api.saveCampaign(camp, !c, unverified); o.onSaved(camp.slug, camp.prefix); }
    catch (x) {
      if (x instanceof api.ApiError && x.body.busy && attempt < 4) { await wait(x.body.retryAfter ?? 5); return save(unverified, attempt + 1); }
      btn.disabled = false; btn.textContent = t('ed.save');
      err.textContent = errText(x);
      if (x instanceof api.ApiError && x.body.retryable) {                         // Wikidata was too slow: offer to save without the check
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'btn alt'; b.id = 'f-save-anyway'; b.textContent = t('ed.saveAnyway');
        b.onclick = () => void save(true);
        err.append(' ', b);
      }
    }
  }
  $('f-save').onclick = () => {
    clearTimeout(autoTimer);
    void save(slowAt === fingerprint());      // Wikidata already said "too slow" for this very query: do not wait for it again
  };
  if (c) $('f-del').onclick = async () => {
    if (!await confirmDialog(t('delete.campaign', { title: c.title }), t('dialog.delete'))) return;
    try { await api.deleteCampaign(c.slug); o.onSaved(''); location.href = '/'; } catch (x) { $('f-err').textContent = errText(x); }
  };
}

/** Guided mode: pick kinds + a place, the SPARQL (and a suggested title and URL name) are generated. */
function wireGuided(e: HTMLElement, sparql: HTMLTextAreaElement, title: HTMLInputElement, slug: HTMLInputElement, recheck: () => void, getPrefix: () => CampaignPrefix): () => void {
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
    if (!slugTouched) { slug.value = suggestSlug(b, getPrefix()); setting = true; slug.dispatchEvent(new Event('input')); setting = false; }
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

  /** The web address uses English names. Look the English name up once an item is picked, and update the suggestion when it arrives. */
  const withEnglish = (x: Entity) => { if (!x.en) void englishName(x.id).then(n => { if (n) { x.en = n; update(); } }); };
  search('g-kq', 'g-kres', x => {
    withEnglish(x);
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
    withEnglish(x);
    area = x;
    const ap = q('g-area'); ap.hidden = false; ap.textContent = `📍 ${x.label}${x.description ? ' (' + x.description + ')' : ''}`;
    update();
  });
  return update;
}
