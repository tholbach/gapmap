import * as maplibregl from 'maplibre-gl';
import type { ExpressionSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// MapLibre 6 runs its map work in a separate worker file. Without this line the build does not ship that file, and the map
// stays empty in production ("Worker failed to load"). In development Vite serves it anyway, so the bug only shows when built.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import '@fontsource-variable/plus-jakarta-sans';
import * as api from './api';
import { loadArea, fetchInfo, fetchNamesAndTypes, propLabel, type Box } from '../core/sparql';
import type { Campaign, Item } from '../core/types';
import { openEditor, closeEditor } from './editor';
import { applyUploads, rememberUpload } from './uploaded';
import { openAbout, closeAbout } from './about';
import { openCampaigns, openMaps, closeLists } from './lists';
import { openAdmin } from './admin';
import { closeTour, startTour } from './tour';
import { confirmDialog } from './dialog';
import { confetti } from './confetti';
import { mountSearch } from './search';
import { creditHtml, creditFallbackHtml } from './credit';
import { commonsFilePage, commonsThumb, fileCredit } from '../core/commons';
import { mountNearby, mountPhotoFlow, type PhotoDraft } from './photo';
import { itemCommonsCategory } from '../core/categories';
import { addPinImages, COLORS } from './pins';
import { errText, getLang, LANGS, t, type Key } from '../core/i18n';
import { applyStatic, chooseLang, initLang } from './i18n';
import { CAMPAIGN_EDIT_RE, campaignPath } from '../core/links';
import { isMapPath, parseView, viewQuery, type View } from '../core/view';
import { wmFetch } from '../core/http';
import { arrow, bearing, directionsUrl, distanceM, formatDistance } from '../core/geo';
maplibregl.setWorkerUrl(workerUrl);

initLang();
applyStatic();

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const DEFAULT_PROPS = ['P18'];
/**
 * Where the explore map opens when it does not know where the visitor is: open countryside (Páramo de Masa, Burgos).
 * A phone-sized view there holds about 6 Wikidata items, a city centre holds thousands, so nothing heavy is loaded
 * until the visitor shares their position, searches a place or moves the map.
 */
const QUIET_START = { lat: 42.6, lon: -3.7, zoom: 13 };

let user: string | null = null;
let devLoginOn = false;
let canUpload = false;
let isAdminUser = false;
let uploadTarget: 'test' | 'prod' = 'test';
let campaign: Campaign | null = null;
let items: Item[] = [];
let props = DEFAULT_PROPS;
let loadTimer: number | undefined;
let fitOnLoad = false;                   // set after a campaign was saved: the next load shows all of its data, whatever the start settings say
let freshness: api.CampaignItems | null = null;
type Filter = 'all' | 'missing' | 'done';
let filter: Filter = 'all';
/** How close to one of its places a visitor has to be for a campaign to open around them. */
const AT_CAMPAIGN_M = 2000;

const isPrivate = () => campaign?.visibility === 'private';
const ago = (ts: number) => { const m = Math.round((Date.now() - ts) / 60000); return m < 1 ? t('time.now') : m < 60 ? t('time.min', { n: m }) : t('time.hour', { n: Math.round(m / 60) }); };

const FONT = ['Noto Sans Bold'];
const map = new maplibregl.Map({
  container: 'map',
  // Colourful open vector basemap (OpenFreeMap, built on OpenStreetMap data). No API key needed.
  style: 'https://tiles.openfreemap.org/styles/liberty',
  center: [QUIET_START.lon, QUIET_START.lat], zoom: QUIET_START.zoom,
  attributionControl: false,
});
map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
map.once('idle', () => document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'));
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');

function status(msg: string, ms = 0) {
  const el = $('status');
  el.textContent = msg; el.style.display = msg ? 'block' : 'none';
  if (ms) setTimeout(() => { if (el.textContent === msg) el.style.display = 'none'; }, ms);
}

/**
 * The "loading from Wikidata" panel. Wikidata answers at its own pace (sometimes up to a minute), so say clearly where the
 * data comes from, count the seconds, and say when it is slow. The map stays usable meanwhile.
 */
let loadingTimer: ReturnType<typeof setInterval> | null = null;
function startLoading(kind: 'explore' | 'campaign' | 'refresh') {
  stopLoading();
  status('');
  const el = $('loading'), started = Date.now();
  $('ld-title').textContent = t(kind === 'explore' ? 'load.explore' : kind === 'campaign' ? 'load.campaign' : 'load.refresh');
  $('ld-note').textContent = t('load.note');
  const slow = $('ld-slow');
  slow.textContent = t('load.slow');
  const tick = () => { const s = Math.floor((Date.now() - started) / 1000); $('ld-time').textContent = t('load.seconds', { s }); slow.hidden = s < 8; };
  tick();
  el.hidden = false;
  loadingTimer = setInterval(tick, 1000);
}
function stopLoading() {
  if (loadingTimer) clearInterval(loadingTimer);
  loadingTimer = null;
  $('loading').hidden = true;
}

const state = (it: Item) => {
  const n = props.filter(p => it.have[p]).length;
  return n === 0 ? 'missing' : n === props.length ? 'done' : 'partial';
};

function render() {
  const src = map.getSource('items') as maplibregl.GeoJSONSource | undefined;
  if (!src) return;
  const shown = items.filter(it => filter === 'all' || (filter === 'done') === (state(it) === 'done'));
  const nDone = items.filter(i => state(i) === 'done').length;
  const counts = { all: items.length, missing: items.length - nDone, done: nDone };
  document.querySelectorAll<HTMLElement>('#filters button').forEach(b => {
    b.classList.toggle('on', b.dataset.f === filter);
    b.querySelector('b')!.textContent = String(counts[b.dataset.f as Filter]);
  });
  src.setData({
    type: 'FeatureCollection',
    features: shown.map(it => ({
      type: 'Feature', geometry: { type: 'Point', coordinates: [it.lon, it.lat] },
      properties: { qid: it.qid, state: state(it) },
    })),
  });
  if (campaign && !isPrivate()) {
    const done = items.filter(i => state(i) === 'done').length;
    const pct = items.length ? Math.round((100 * done) / items.length) : 0;
    const ring = $('progress'); ring.hidden = false;
    ring.classList.toggle('full', pct === 100);
    ring.querySelector<SVGCircleElement>('.fg')!.style.strokeDasharray = `${pct} 100`;
    ring.querySelector('.pct')!.textContent = `${pct}%`;
    ring.title = `${done} / ${items.length}`;
    status(t('status.progress', { done, total: items.length }) + (freshness ? t('status.fresh', { ago: ago(freshness.updated), refreshing: freshness.stale ? t('status.refreshingSuffix') : '' }) : ''), 4000);
    // Every place has a photo: celebrate once per campaign and visit.
    if (items.length && done === items.length && !celebrated.has(campaign.slug)) {
      celebrated.add(campaign.slug);
      setTimeout(() => { confetti(); status(t('celebrate.done'), 6000); }, 600);
    }
  }
}

const celebrated = new Set<string>();

/**
 * The welcome card of a public campaign: its cover photo (with credit), the description, how far it is, and a button
 * that starts the first photo hunt. Shown once per campaign and visitor, and again from the menu.
 */
/** Hand a link on: the phone's share sheet where there is one, else copy it. */
async function shareLink(url: string, title: string) {
  if (/Android|iPhone|iPad|iPod/.test(navigator.userAgent) && navigator.share) { navigator.share({ title, url }).catch(() => {}); return; }
  try { await navigator.clipboard.writeText(url); status(t('view.copied'), 2500); } catch { status(url, 10000); }
}

function showIntro(force = false) {
  const el = $('intro');
  const c = campaign;
  if (!c || isPrivate() || (!c.cover && !c.description)) { el.hidden = true; return; }
  const key = `gm_intro_${c.slug}`;
  if (!force) { try { if (localStorage.getItem(key)) return; } catch { /* storage blocked: show it */ } }
  const done = items.filter(i => state(i) === 'done').length;
  const pct = items.length ? Math.round((100 * done) / items.length) : 0;
  el.innerHTML = `${c.cover ? `<div class="intro-cover"><img src="${esc(commonsThumb(c.cover, 800))}" alt=""><span class="credit-line" id="intro-credit">${creditFallbackHtml(commonsFilePage(c.cover))}</span></div>` : ''}
    <div class="intro-body"><button type="button" class="intro-close" aria-label="${t('app.close')}">×</button>
      <h3>${esc(c.title)}</h3>${c.description ? `<p>${esc(c.description)}</p>` : ''}
      ${items.length ? `<div class="intro-progress"><progress max="100" value="${pct}"></progress><span>${t('status.progress', { done, total: items.length })}</span></div>` : ''}
      <div class="intro-share"><code>${esc(location.host + campaignPath(c))}</code><button type="button" class="pill-btn" id="intro-share">🔗 ${t('view.copy')}</button></div>
      <button type="button" class="btn" id="intro-go">${t('gap.nearest')}</button></div>
    <button class="linkbtn" id="intro-tour" type="button">${t('tour.how')}</button>`;
  el.hidden = false;
  if (c.cover) fileCredit(c.cover).then(cr => { const l = document.getElementById('intro-credit'); if (l) l.innerHTML = creditHtml(cr, true); }).catch(() => { /* the Commons link stays */ });
  const dismiss = () => { el.hidden = true; try { localStorage.setItem(key, '1'); } catch { /* ignore */ } };
  el.querySelector('.intro-close')!.addEventListener('click', dismiss);
  el.querySelector('#intro-tour')!.addEventListener('click', () => { dismiss(); tour(); });
  el.querySelector('#intro-go')!.addEventListener('click', () => { dismiss(); $('gap-btn').click(); });
  el.querySelector('#intro-share')!.addEventListener('click', () => shareLink(location.origin + campaignPath(c), c.title));
}

// ---- shareable views: the address bar always says where the map looks and which item is open ----
let selectedQid: string | null = null;
let urlOn = false;                       // off while a page is being set up, so a half-built view never overwrites the link
let linked: View = {};                   // the view the opened link asked for (only while it is being applied)

function syncUrl() {
  if (!urlOn || !isMapPath(location.pathname)) return;
  const c = map.getCenter();
  const next = location.pathname + viewQuery({ lat: c.lat, lon: c.lng, zoom: map.getZoom(), item: selectedQid ?? undefined });
  if (next !== location.pathname + location.search) history.replaceState(history.state, '', next);
}

/** Where an item is, for a link that names only the item. */
async function itemPosition(qid: string): Promise<{ lat: number; lon: number } | null> {
  try {
    const r = await wmFetch(`https://www.wikidata.org/w/api.php?${new URLSearchParams({ action: 'wbgetclaims', entity: qid, property: 'P625', format: 'json', origin: '*' })}`);
    const v = (await r.json())?.claims?.P625?.[0]?.mainsnak?.datavalue?.value;
    return typeof v?.latitude === 'number' && typeof v?.longitude === 'number' ? { lat: v.latitude, lon: v.longitude } : null;
  } catch { return null; }
}

/** Open the item a link names, once the items are loaded. An item that is not on this map is said so, not guessed at. */
function openLinkedItem(v: View) {
  if (!v.item) return;
  const it = items.find(i => i.qid === v.item);
  if (!it) return status(t('view.itemGone', { qid: v.item }), 6000);
  showSheet(it, v.lat === undefined ? 16 : undefined);
}

async function load() {
  try {
    if (campaign) startLoading('campaign');
    if (campaign) {
      if (items.length) return status('');
      const r = await api.getItems(campaign.slug);
      items = r.items; applyUploads(items);
      freshness = r;
      if (isPrivate() && !items.length) status(t('map.empty'), 7000);
      if (items.length) {
        const b = new maplibregl.LngLatBounds();
        items.forEach(i => b.extend([i.lon, i.lat]));
        // A visitor who is at one of the places stays where they are; anybody farther away is shown the campaign, not their own street.
        const here = userPos;
        if (!fitOnLoad && linked.lat === undefined && here && items.some(i => distanceM(i, here) <= AT_CAMPAIGN_M)) map.jumpTo({ center: [here.lon, here.lat], zoom: 15 });
        else if (fitOnLoad || (campaign.startMode !== 'view' && linked.lat === undefined)) map.fitBounds(b, { padding: 60, maxZoom: 16, duration: fitOnLoad ? 900 : 0 });
      }
    } else {
      await loadExplore();
      return;
    }
    render();
    if (campaign && !isPrivate() && !linked.item) showIntro();
  } catch (e) {
    status(errText(e));
  } finally {
    if (campaign) stopLoading();
    fitOnLoad = false;
  }
}

// ---- Explore: any Wikidata item around the map view, loaded live (never cached on the server) ----
const EXPLORE_MIN_ZOOM = 12;
let exploreBox: Box | null = null;      // the (padded) area currently loaded
let exploreZoom = 0, exploreTruncated = false;
let exploreAbort: AbortController | null = null;

const inside = (inner: Box, outer: Box) => inner.west >= outer.west && inner.east <= outer.east && inner.south >= outer.south && inner.north <= outer.north;
const resetExplore = () => { exploreAbort?.abort(); exploreAbort = null; exploreBox = null; exploreTruncated = false; stopLoading(); };

async function loadExplore() {
  const z = map.getZoom();
  if (z < EXPLORE_MIN_ZOOM) {
    resetExplore(); items = []; render();
    return status(t('status.zoomIn'));
  }
  const b = map.getBounds();
  const view: Box = { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() };
  // Still inside what we loaded? Then do nothing, unless the area was cut off and the user zoomed in since.
  if (exploreBox && inside(view, exploreBox) && !(exploreTruncated && z > exploreZoom + 0.5)) return;

  // Load a bit more than the screen so small pans do not trigger a new query.
  const padX = (view.east - view.west) * 0.25, padY = (view.north - view.south) * 0.25;
  const want: Box = { west: view.west - padX, east: view.east + padX, south: view.south - padY, north: view.north + padY };
  exploreAbort?.abort();
  const ctl = exploreAbort = new AbortController();
  startLoading('explore');
  try {
    const r = await loadArea(want, props, { signal: ctl.signal });
    if (ctl.signal.aborted) return;
    stopLoading();
    items = r.items; applyUploads(items); exploreBox = want; exploreZoom = z; exploreTruncated = r.truncated;
    render();
    if (r.truncated) status(t('status.tooMany'), 5000);
    else status(t('status.nearbyCount', { n: items.length }), 2000);
  } catch (e) {
    if ((e as Error).name === 'AbortError') return;      // a newer load took over (and shows its own panel)
    stopLoading();
    status(errText(e));
  }
}

function scheduleLoad() {
  if (campaign) return;
  clearTimeout(loadTimer);
  loadTimer = window.setTimeout(load, 600);
}

map.on('load', () => {
  addPinImages(map);
  map.addSource('items', { type: 'geojson', data: { type: 'FeatureCollection', features: [] },
    cluster: true, clusterRadius: 44, clusterMaxZoom: 15,
    // how many items in a cluster still need a photo, to colour it by progress
    clusterProperties: { missing: ['+', ['case', ['==', ['get', 'state'], 'done'], 0, 1]] } });
  map.addSource('selected', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  const share: ExpressionSpecification = ['/', ['get', 'missing'], ['get', 'point_count']];
  map.addLayer({ id: 'clusters', type: 'circle', source: 'items', filter: ['has', 'point_count'],
    paint: {
      // all done: green, some missing: amber, mostly missing: orange, all missing: red
      'circle-color': ['step', share, COLORS.done, 0.01, COLORS.partial, 0.5, '#ff8a3d', 0.99, COLORS.missing],
      'circle-radius': ['step', ['get', 'point_count'], 17, 20, 23, 100, 30],
      'circle-stroke-width': 4, 'circle-stroke-color': 'rgba(255,255,255,.9)',
    } });
  map.addLayer({ id: 'cluster-n', type: 'symbol', source: 'items', filter: ['has', 'point_count'],
    layout: { 'text-field': ['get', 'point_count_abbreviated'], 'text-size': 14, 'text-font': FONT, 'text-allow-overlap': true },
    paint: { 'text-color': '#fff', 'text-halo-color': 'rgba(0,0,0,.25)', 'text-halo-width': 1 } });
  // ground ring under the selected pin
  map.addLayer({ id: 'sel-ring', type: 'circle', source: 'selected',
    paint: { 'circle-radius': 14, 'circle-color': 'rgba(42,109,244,.25)', 'circle-stroke-width': 2, 'circle-stroke-color': '#2a6df4' } });
  const byState = (done: number, other: number): ExpressionSpecification => ['match', ['get', 'state'], 'done', done, other];
  map.addLayer({ id: 'pins', type: 'symbol', source: 'items', filter: ['!', ['has', 'point_count']],
    layout: {
      'icon-image': ['concat', 'pin-', ['get', 'state']], 'icon-anchor': 'bottom',
      'icon-allow-overlap': true, 'icon-ignore-placement': true,
      // needs-photo pins are larger and drawn on top of finished ones
      'icon-size': ['interpolate', ['linear'], ['zoom'], 8, byState(0.5, 0.7), 16, byState(0.75, 1.05)],
      'symbol-sort-key': ['match', ['get', 'state'], 'done', 0, 'partial', 1, 2],
    },
    paint: { 'icon-opacity': ['match', ['get', 'state'], 'done', 0.8, 1] } });
  map.on('click', 'clusters', async e => {
    const f = e.features![0];
    const z = await (map.getSource('items') as maplibregl.GeoJSONSource).getClusterExpansionZoom(f.properties!.cluster_id);
    map.easeTo({ center: (f.geometry as any).coordinates, zoom: z });
  });
  map.on('click', 'pins', e => showSheet(items.find(i => i.qid === e.features![0].properties!.qid)!));
  map.on('click', () => { $('drawer').hidden = true; });
  map.on('click', e => { if (!map.queryRenderedFeatures(e.point, { layers: ['pins', 'clusters'] }).length) hideSheet(); });
  for (const l of ['pins', 'clusters']) {
    map.on('mouseenter', l, () => (map.getCanvas().style.cursor = 'pointer'));
    map.on('mouseleave', l, () => (map.getCanvas().style.cursor = ''));
  }
  route();
});
map.on('moveend', scheduleLoad);
map.on('moveend', syncUrl);

const NO_PHOTO_LINES: Key[] = ['sheet.noPhoto.0', 'sheet.noPhoto.1', 'sheet.noPhoto.2', 'sheet.noPhoto.3'];
const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

/** `zoom` is only passed when we want to move closer (the Nearby list). A tap on a pin keeps the current zoom. */
function showSheet(it: Item, zoom?: number) {
  const sheet = $('sheet');
  $('list').hidden = true; $('drawer').hidden = true;
  selectedQid = it.qid; syncUrl();
  const st = state(it);
  const firstFile = props.map(p => it.have[p]).find(Boolean);
  const mobile = /Android|iPhone|iPad|iPod/.test(navigator.userAgent);

  const pills = props.length > 1
    ? `<div class="pills">${props.map(p => it.have[p] ? `<span class="pill ok">✓ ${propLabel(p)}</span>` : `<span class="pill miss">✗ ${propLabel(p)}</span>`).join('')}</div>` : '';
  const statusHtml = st === 'missing'
    ? `<div class="poi-msg">${t(NO_PHOTO_LINES[hash(it.qid) % NO_PHOTO_LINES.length])}</div>${pills}`
    : `${firstFile ? `<a class="hero" target="_blank" rel="noopener" href="https://commons.wikimedia.org/wiki/File:${encodeURIComponent(firstFile)}">
          <img loading="lazy" alt="" src="https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(firstFile)}?width=720"></a>
        <div class="hero-credit" id="hero-credit">${creditFallbackHtml(`https://commons.wikimedia.org/wiki/File:${encodeURIComponent(firstFile.replace(/ /g, '_'))}`)}</div>` : ''}
       <div class="poi-msg">${t(st === 'done' ? 'sheet.done' : 'sheet.partial')}</div>${pills}`;

  sheet.innerHTML = `
    <header class="poi-head ${st}">
      <div class="poi-badge">${st === 'done' ? '✅' : '📷'}</div>
      <div class="poi-title"><h2 id="sh-label">${it.label === it.qid ? '…' : esc(it.label)}</h2><div class="poi-sub" id="sh-sub"></div></div>
      <button class="poi-close" id="sh-close" type="button" aria-label="${t('app.close')}">×</button>
    </header>
    <div class="poi-body">
      <div class="poi-status ${st}">${statusHtml}</div>
      ${st === 'done'
        ? `<details class="more-photo"><summary>${t('sheet.addAnother')}</summary><div id="photo-area"></div></details>`
        : '<div id="photo-area"></div>'}
      <div class="poi-links">
        <a class="pill-btn" id="sh-dir" rel="noopener" href="${directionsUrl(it, it.label)}" ${mobile ? '' : 'target="_blank"'}>${t('sheet.directions')}</a>
        <a class="pill-btn" id="sh-wd" target="_blank" rel="noopener" href="https://www.wikidata.org/wiki/${it.qid}">${t('sheet.wikidata')}</a>
        <a class="pill-btn" id="sh-cm" target="_blank" rel="noopener" href="https://commons.wikimedia.org/w/index.php?search=${encodeURIComponent(it.label)}">${t('sheet.commonsSearch')}</a>
        <button class="pill-btn" id="sh-share" type="button">🔗 ${t('view.copy')}</button>
      </div>
      <div id="map-actions"></div>
      <h3 class="poi-h3">${t('sheet.nearbyHeading')}</h3>
      <div id="nearby"></div>
    </div>`;
  sheet.hidden = false;
  sheet.scrollTop = 0;
  $('sh-close').onclick = hideSheet;
  $('sh-share').onclick = () => shareLink(location.href, it.label);       // the address already says where we are and which item is open
  setSelected(it);
  // bring the pin into the part of the map the sheet does not cover
  padded = true;
  // wide screens show the sheet as a side panel on the left, narrow ones as a bottom sheet
  const wide = matchMedia('(min-width: 800px)').matches;
  map.easeTo({ center: [it.lon, it.lat], zoom: zoom ? Math.max(map.getZoom(), zoom) : map.getZoom(),
    padding: wide ? { left: sheet.offsetWidth, bottom: 0, top: 0, right: 0 } : { bottom: Math.round(sheet.offsetHeight), left: 0, top: 0, right: 0 }, duration: 450 });
  mountPhotoFlow($('photo-area'), it, canUpload ? uploadPhoto : undefined, campaign?.categories ?? [], {
    testSite: uploadTarget === 'test' ? 'test-commons.wikimedia.org' : null,
    onUploaded: o => {
      confetti(); status(t('upload.done'), 5000);
      if (uploadTarget !== 'prod') return;                       // a test upload does not make the real place "done"
      rememberUpload(it.qid, o.filename);                         // remember first, then mark: the marking reads what was remembered
      applyUploads(items); render();      // the marker turns green right away (on the current list, which may have been reloaded meanwhile) and stays so after a reload
    },
  });
  mountNearby($('nearby'), it, {
    // Linking a photo that is already on Commons: only for people who may edit, on the real wikis (a test wiki cannot see real Commons files), and only while the item has no image.
    linkable: canUpload && uploadTarget === 'prod' && !it.have['P18'],
    onLinked: filename => { rememberUpload(it.qid, filename); applyUploads(items); render(); confetti(); status(t('link.done'), 5000); },
  });
  if (firstFile) fileCredit(firstFile).then(c => { const el = document.getElementById('hero-credit'); if (el) el.innerHTML = creditHtml(c); }).catch(() => { /* the file page link stays */ });
  mountMapActions($('map-actions'), it);

  // "Short description · 120 m ↗", filled in as soon as the pieces are known.
  let description = '';
  const sub = () => {
    const bits: string[] = [];
    if (description) bits.push(esc(description));
    if (userPos) bits.push(`${formatDistance(distanceM(it, userPos))} ${arrow(bearing(userPos, it))}`);
    else bits.push(it.qid);
    const el = document.getElementById('sh-sub'); if (el) el.innerHTML = bits.join(' · ');
  };
  refreshSub = sub;
  sub();
  fetchInfo(it.qid).then(info => {
    it.label = info.label; description = info.description; sub();
    const h = document.getElementById('sh-label'); if (h) h.textContent = info.label;
    const dir = document.getElementById('sh-dir') as HTMLAnchorElement | null; if (dir) dir.href = directionsUrl(it, info.label);
    const cm = document.getElementById('sh-cm') as HTMLAnchorElement | null;
    if (cm && !cm.dataset.category) cm.href = `https://commons.wikimedia.org/w/index.php?search=${encodeURIComponent(info.label)}`;
  }).catch(() => {});
  // A real Commons category beats a text search: link straight to it, and say so.
  itemCommonsCategory(it.qid).then(cat => {
    const cm = document.getElementById('sh-cm') as HTMLAnchorElement | null;
    if (!cat || !cm || $('sheet').hidden) return;
    cm.dataset.category = cat;
    cm.href = `https://commons.wikimedia.org/wiki/Category:${encodeURIComponent(cat.replace(/ /g, '_'))}`;
    cm.textContent = t('sheet.commonsCat');
    cm.title = `Category:${cat}`;
  }).catch(() => {});
}
/** What the photo flow does when "Upload" is pressed: send the cleaned photo and its details to our server. */
async function uploadPhoto(d: PhotoDraft, progress: (p: api.UploadProgress) => void) {
  const done = await api.uploadPhoto(d.file, {
    qid: d.qid, title: d.title, descriptions: d.descriptions, licence: d.licence, categories: d.categories, uncategorized: d.uncategorized,
    takenAt: d.takenAt, location: d.locationInFile && d.lat !== null && d.lon !== null ? { lat: d.lat, lon: d.lon } : null,
  }, progress);
  if (!d.setImage) return done;
  // The photo is already on Commons at this point, so a problem with the Wikidata step is reported next to the success, not instead of it.
  try {
    progress({ step: 'wikidata' });
    const r = await api.setItemImage(d.qid, done.filename);
    return { ...done, note: t(r.status === 'set' ? 'upload.imageSet' : 'upload.imageHas') };
  } catch (e) {
    return { ...done, note: t('upload.imageFailed', { reason: errText(e) }) };
  }
}

/** Create a private map starting at the current map view. */
async function createMapHere(title: string) {
  const c = map.getCenter();
  return api.createMap(title.trim(), { lat: +c.lat.toFixed(5), lon: +c.lng.toFixed(5), zoom: +map.getZoom().toFixed(1) });
}

/** "Add to my map" in the popup, or "Remove from this map" when the open map is one of mine. */
function mountMapActions(el: HTMLElement, it: Item) {
  if (isPrivate() && campaign!.owner === user) {
    el.innerHTML = `<button class="pill-btn" id="mp-rm" type="button">${t('map.removeHere')}</button>`;
    el.querySelector('#mp-rm')!.addEventListener('click', async () => {
      try {
        await api.removeMapItem(campaign!.slug, it.qid);
        items = items.filter(x => x.qid !== it.qid); render(); hideSheet(); status(t('map.removed'), 2500);
      } catch (err) { status(errText(err), 4000); }
    });
    return;
  }
  el.innerHTML = `<button class="pill-btn" id="mp-add" type="button">${t('map.add')}</button><div class="mp-menu" id="mp-menu" hidden></div>`;
  const menu = el.querySelector<HTMLElement>('#mp-menu')!;
  const done = (title: string) => { menu.hidden = true; status(t('map.added', { title }), 3000); };
  el.querySelector('#mp-add')!.addEventListener('click', async () => {
    if (!user) { menu.hidden = false; menu.innerHTML = `<div class="hint">${t('map.loginToAdd')} <a href="/api/auth/login">${t('drawer.login')}</a>${devLoginOn ? ` · <a href="/api/auth/dev-login">${t('drawer.devLogin')}</a>` : ''}</div>`; return; }
    if (!menu.hidden) { menu.hidden = true; return; }
    menu.hidden = false; menu.innerHTML = '…';
    try {
      const maps = await api.listMyMaps();
      menu.innerHTML = `<div class="hint">${t('map.pick')}</div>${maps.map(m => `<button type="button" class="pill-btn" data-m="${m.slug}">🔒 ${esc(m.title)}</button>`).join('')}
        <form class="newmap"><input type="text" maxlength="100" placeholder="${esc(t('map.newPh'))}"><button class="btn" type="submit">${t('map.create')}</button></form>`;
      menu.querySelectorAll<HTMLButtonElement>('button[data-m]').forEach((b, i) => b.addEventListener('click', async () => {
        try { await api.addMapItem(b.dataset.m!, it.qid); done(maps[i].title); } catch (err) { status(errText(err), 4000); }
      }));
      menu.querySelector('form')!.addEventListener('submit', async e => {
        e.preventDefault();
        const name = menu.querySelector('input')!.value.trim();
        if (!name) return;
        try { const m = await createMapHere(name); await api.addMapItem(m.slug, it.qid); done(m.title); }
        catch (err) { status(errText(err), 4000); }
      });
    } catch (err) { menu.hidden = true; status(errText(err), 4000); }
  });
}

window.addEventListener('keydown', e => { if (e.key === 'Escape') hideSheet(); });
let padded = false;
const hideSheet = () => {
  $('sheet').hidden = true; setSelected(null); refreshSub = null;
  selectedQid = null; syncUrl();
  if (padded) { padded = false; map.easeTo({ padding: { bottom: 0, left: 0, top: 0, right: 0 }, duration: 300 }); }
};

let pulse = 0;
function setSelected(it: Pick<Item, 'lat' | 'lon'> | null) {
  const src = map.getSource('selected') as maplibregl.GeoJSONSource | undefined;
  cancelAnimationFrame(pulse);
  if (!src) return;
  src.setData({ type: 'FeatureCollection', features: it ? [{ type: 'Feature', geometry: { type: 'Point', coordinates: [it.lon, it.lat] }, properties: {} }] : [] });
  if (!it || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const t0 = performance.now();
  const tick = (t: number) => {
    const k = Math.max(0, (t - t0) % 1400) / 1400;
    map.setPaintProperty('sel-ring', 'circle-radius', 12 + 10 * k);
    map.setPaintProperty('sel-ring', 'circle-stroke-opacity', 1 - k);
    pulse = requestAnimationFrame(tick);
  };
  pulse = requestAnimationFrame(tick);
}
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

let userPos: { lat: number; lon: number } | null = null;
let marker: maplibregl.Marker | null = null;

/** Put the blue dot where the phone is. Everything that shows a distance reads `userPos`, so it follows along. */
function setPosition(p: GeolocationPosition) {
  userPos = { lat: p.coords.latitude, lon: p.coords.longitude };
  if (!marker) {
    const el = document.createElement('div');
    el.className = 'me-dot';
    el.setAttribute('aria-hidden', 'true');
    marker = new maplibregl.Marker({ element: el });
  }
  marker.setLngLat([userPos.lon, userPos.lat]).addTo(map);
}

// ---- live position: once the person has shared it, the dot and all distances keep up while they walk ----
let watchId: number | null = null;
let refreshSub: (() => void) | null = null;       // updates the distance line of the open place
let lastListAt = 0;
function followPosition() {
  if (watchId !== null || !navigator.geolocation) return;
  watchId = navigator.geolocation.watchPosition(p => {
    setPosition(p);
    refreshSub?.();
    // the "nearby" list re-sorts, but not more than every few seconds
    if (!$('list').hidden && Date.now() - lastListAt > 4000) { lastListAt = Date.now(); showList(); }
  }, () => { /* a lost signal keeps the last known position */ }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
}
function stopFollowing() { if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; } }
// no GPS drain in the background: pause while the page is hidden, resume when it is back
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopFollowing();
  else if (userPos) followPosition();
});

function locate() {
  if (!navigator.geolocation) return status(t('status.noGps'), 3000);
  navigator.geolocation.getCurrentPosition(p => {
    setPosition(p);
    followPosition();
    if (!$('list').hidden) showList();
    map.flyTo({ center: [p.coords.longitude, p.coords.latitude], zoom: Math.max(map.getZoom(), 15) });
  }, () => status(t(campaign ? 'status.noPosCampaign' : 'status.noPos'), 3000), { enableHighAccuracy: true, timeout: 8000 });
}
$('locate').onclick = locate;

// ---- drawer & routing ----
/** The menu stays short: places to go, actions for what is open, account, language. Lists live on their own pages. */
/** A menu row: a leading emoji in the translated text becomes a small icon chip. */
function row(text: string, attrs: string, tag: 'a' | 'button' = 'a'): string {
  const m = /^(\p{Extended_Pictographic}\uFE0F?|[✎↻➕])\s*(.*)$/u.exec(text);
  const inner = m ? `<span class="ico">${m[1]}</span><span>${m[2]}</span>` : `<span>${text}</span>`;
  return `<${tag} ${attrs}>${inner}</${tag}>`;
}

function drawer() {
  const d = $('drawer');
  const mine = !!campaign && !!user && campaign.owner === user;
  const done = items.filter(i => state(i) === 'done').length;
  // The open campaign at the top of the menu: what it is, how far it is, and its link to hand on.
  const campBox = campaign && !isPrivate() ? `<div class="camp-box"><h3>${esc(campaign.title)}</h3>
      ${campaign.description ? `<p>${esc(campaign.description.length > 160 ? campaign.description.slice(0, 157) + '…' : campaign.description)}</p>` : ''}
      <div class="camp-meta">${items.length ? `<span>${t('status.progress', { done, total: items.length })}</span>` : ''}${campaign.owner ? `<span>${t('drawer.by', { user: esc(campaign.owner) })}</span>` : ''}</div>
      <div class="intro-share"><code>${esc(location.host + campaignPath(campaign))}</code><button type="button" class="pill-btn" id="drawer-share">🔗 ${t('view.copy')}</button></div></div>` : '';
  d.innerHTML = `
    ${campBox}
    ${row(t('drawer.explore'), 'href="/" data-nav')}
    ${row(t('nav.campaigns'), 'href="/campaigns" data-nav')}
    ${user ? row(t('nav.myMaps'), 'href="/maps" data-nav') : ''}
    ${campaign && !isPrivate() && (campaign.cover || campaign.description) && !mine ? `<h3>${t('drawer.thisCampaign')}</h3>${row(t('drawer.aboutCampaign'), 'class="link" id="about-campaign"', 'button')}` : ''}
    ${mine && !isPrivate() ? `<h3>${t('drawer.thisCampaign')}</h3>${row(t('drawer.aboutCampaign'), 'class="link" id="about-campaign"', 'button')}${row(t('drawer.edit'), `href="${campaignPath(campaign!)}/edit" data-nav`)}${row(t('drawer.refresh'), 'class="link" id="refresh"', 'button')}` : ''}
    ${mine && isPrivate() ? `<h3>${t('map.thisMap')}</h3>${row(t('map.rename'), 'class="link" id="map-rename"', 'button')}${row(t('drawer.refresh'), 'class="link" id="refresh"', 'button')}${row(t('map.delete'), 'class="link danger-text" id="map-delete"', 'button')}` : ''}
    ${row('🧭 ' + t('tour.start'), 'class="link" id="start-tour"', 'button')}
    <h3>${t('drawer.account')}</h3>
    ${user ? `<div class="who">${t('drawer.loggedIn', { user: `<b>${esc(user)}</b>` })}</div>${row('🚪 ' + t('drawer.logout'), 'class="link" id="logout"', 'button')}`
           : `${row('🔑 ' + t('drawer.login'), 'href="/api/auth/login"')}${devLoginOn ? row('🧪 ' + t('drawer.devLogin'), 'href="/api/auth/dev-login"') : ''}`}
    <h3>${t('drawer.language')}</h3>
    <div class="langs">${LANGS.map(l => `<button type="button" class="lang ${l.id === getLang() ? 'on' : ''}" data-lang="${l.id}" lang="${l.id}">${l.name}</button>`).join('')}</div>
    ${isAdminUser ? row('🛠 Admin', 'href="/admin" data-nav') : ''}
    ${row('ℹ️ ' + t('about.title'), 'href="/about" data-nav class="gap-top"', 'a')}`;
  d.querySelector('#drawer-share')?.addEventListener('click', () => shareLink(location.origin + campaignPath(campaign!), campaign!.title));
  d.querySelector('#start-tour')!.addEventListener('click', tour);
  d.querySelector('#about-campaign')?.addEventListener('click', () => { d.hidden = true; showIntro(true); });
  d.querySelectorAll<HTMLElement>('.lang').forEach(b => b.addEventListener('click', () => chooseLang(b.dataset.lang as 'en' | 'es' | 'de')));
  d.querySelector('#refresh')?.addEventListener('click', async () => {
    d.hidden = true; startLoading('refresh');
    try { const r = await api.refreshItems(campaign!.slug); items = r.items; applyUploads(items); freshness = r; render(); }
    catch (e) { status(errText(e), 5000); }
    finally { stopLoading(); }
  });
  d.querySelector('#map-rename')?.addEventListener('click', async () => {
    const name = prompt(t('map.renamePrompt'), campaign!.title)?.trim();
    if (!name) return;
    try { await api.renameMap(campaign!.slug, name); campaign!.title = name; $('title').textContent = `🔒 ${name}`; d.hidden = true; }
    catch (err) { status(errText(err), 4000); }
  });
  d.querySelector('#map-delete')?.addEventListener('click', async () => {
    d.hidden = true;
    if (!await confirmDialog(t('delete.map', { title: campaign!.title }), t('dialog.delete'))) return;
    try { await api.deleteCampaign(campaign!.slug); navigate('/'); status(t('delete.done'), 2500); } catch (err) { status(errText(err), 4000); }
  });
  d.querySelector('#logout')?.addEventListener('click', async () => { await api.logout(); user = null; drawer(); });
}
document.querySelectorAll<HTMLElement>('#filters button').forEach(b => {
  b.onclick = () => { filter = b.dataset.f as Filter; render(); };
});

$('menu').onclick = () => {
  const d = $('drawer');
  if (d.hidden) { drawer(); hideSheet(); $('list').hidden = true; }   // one panel at a time
  d.hidden = !d.hidden;
};

document.addEventListener('click', e => {
  const a = (e.target as HTMLElement).closest('a[data-nav]') as HTMLAnchorElement | null;
  if (!a) return;
  e.preventDefault(); history.pushState(null, '', a.getAttribute('href')); $('drawer').hidden = true; route();
});
window.addEventListener('popstate', route);

export function navigate(path: string) { history.pushState(null, '', path); route(); }

/** Once the list of all places is opened: look up each name and kind in the reader's language. */
async function namePlaces(d: HTMLElement) {
  const links = [...d.querySelectorAll<HTMLAnchorElement>('li a')].filter(a => !a.dataset.named);
  const qid = (a: HTMLAnchorElement) => a.href.split('/').pop()!;
  const found = await fetchNamesAndTypes(links.map(qid)).catch(() => null);
  if (!found) return;                                       // tried again the next time it is opened
  for (const a of links) {
    const info = found.get(qid(a));
    if (!info || a.dataset.named) continue;
    a.dataset.named = '1';
    if (info.label) a.textContent = info.label;
    if (info.type) a.insertAdjacentHTML('afterend', ` <small class="tp">${esc(info.type)}</small>`);
  }
}

/** The server puts the campaign's places as text into its page; show that only while this campaign is open. */
function syncPlaces() {
  const d = document.getElementById('places');
  if (!d) return;
  d.hidden = d.dataset.path !== location.pathname;
  d.ontoggle = () => { if ((d as HTMLDetailsElement).open) void namePlaces(d); };
  d.querySelector('summary')!.textContent = t('places.summary', { n: Number(d.dataset.n) });
  const count = d.querySelector('.places-count');
  if (count) count.textContent = t('places.count', { n: Number(d.dataset.n), m: Number(d.dataset.m) });
}

/** Start the guided tour. It needs the map, so from a page it goes there first. */
function tour() {
  $('drawer').hidden = true; $('welcome').hidden = true; $('intro').hidden = true; $('list').hidden = true;
  try { localStorage.setItem('gm_welcome', '1'); } catch { /* ignore */ }
  if (!isMapPath(location.pathname)) navigate('/');
  startTour({
    openPlace: () => {
      const { pt } = reference();
      const open = items.filter(i => state(i) !== 'done');
      if (!open.length) return false;
      showSheet(open.reduce((a, b) => (distanceM(pt, a) <= distanceM(pt, b) ? a : b)), 16);
      return true;
    },
    closePlace: () => hideSheet(),
  });
}

/**
 * The offer of the tour on the map, for people who are here for the first time. Using any button ends it for good;
 * closing the greeting card does not count, or nobody would get to see the offer.
 */
function offerTour() {
  let state: string | null = null;
  try {
    state = localStorage.getItem('gm_tour_hint');
    // Someone who has seen the greeting before this existed is no newcomer.
    if (!state) localStorage.setItem('gm_tour_hint', state = localStorage.getItem('gm_welcome') ? 'done' : 'show');
  } catch { return; /* storage blocked: it could never be dismissed for good */ }
  if (state !== 'show') return;
  const hint = $('tour-hint');
  hint.hidden = false;
  const used = (e: Event) => {
    const button = (e.target as HTMLElement).closest('button, a');
    if (!button || button.matches('#welcome-ok, .intro-close')) return;
    hint.hidden = true;
    try { localStorage.setItem('gm_tour_hint', 'done'); } catch { /* ignore */ }
    document.removeEventListener('click', used, true);
  };
  document.addEventListener('click', used, true);
  hint.addEventListener('click', tour);
}
offerTour();

async function route() {
  closeTour();
  await whoami;
  syncPlaces();
  const path = location.pathname;
  const view = isMapPath(path) ? parseView(location.search) : {};
  urlOn = false; selectedQid = null; linked = view;
  closeEditor(); closeAbout(); closeLists(); hideSheet(); $('list').hidden = true; $('welcome').hidden = true; $('intro').hidden = true; search.close();
  const onPage = /^\/(new|about|campaigns|maps|admin)\/?$/.test(path) || CAMPAIGN_EDIT_RE.test(path);
  $('filters').hidden = onPage; $('search-btn').hidden = onPage;
  resetExplore(); items = []; freshness = null; render();
  $('progress').hidden = true;
  let m: RegExpExecArray | null = null;
  if (path === '/campaigns') {
    $('title').textContent = t('campaigns.title');
    openCampaigns(user, devLoginOn);
  } else if (path === '/maps') {
    $('title').textContent = t('maps.title');
    openMaps(user, async name => { const m = await createMapHere(name); navigate(`/m/${m.slug}`); });
  } else if (path === '/admin') {
    $('title').textContent = 'Admin';
    if (isAdminUser) openAdmin(); else status(t('srv.notFound'), 4000);
  } else if (path === '/about') {
    $('title').textContent = t('about.title');
    openAbout();
  } else if (path === '/new' || (m = CAMPAIGN_EDIT_RE.exec(path))) {
    if (!user) { location.href = '/api/auth/login'; return; }
    const existing = m ? await api.getCampaign(m[1]).catch(() => null) : null;
    $('title').textContent = t(existing ? 'title.edit' : 'title.new');
    openEditor({ map, campaign: existing, user, onSaved: (slug, prefix) => { if (slug) fitOnLoad = true; navigate(campaignPath({ slug, prefix })); } });
  } else if ((m = /^\/(?:c|of|in|m)\/([^/]+)\/?$/.exec(path))) {
    try { campaign = await api.getCampaign(m[1]); }
    catch (e) { campaign = null; status(path.startsWith('/m/') && !user ? t('map.loginNeeded') : errText(e), 5000); return; }
    props = campaign.props;
    // one address per campaign: /c/x, /of/x and /in/x all open it, and the address bar shows the one its organizer chose
    if (!isPrivate() && path.replace(/\/$/, '') !== campaignPath(campaign)) history.replaceState(history.state, '', campaignPath(campaign) + location.search);
    syncPlaces();
    $('title').textContent = (isPrivate() ? '🔒 ' : '') + campaign.title;
    if (view.lat !== undefined) map.jumpTo({ center: [view.lon!, view.lat], zoom: view.zoom ?? campaign.start.zoom });   // a link beats the starting point and the GPS
    else map.jumpTo({ center: [campaign.start.lon, campaign.start.lat], zoom: campaign.start.zoom });
    exploreStartSeq++;                                   // a position still being looked up for the explore map must not move this one
    const mine = campaign;
    await load();
    if (campaign !== mine) return;                       // another page took over while loading
    linked = {}; urlOn = true; openLinkedItem(view); syncUrl();
    return;
  } else {
    campaign = null; props = DEFAULT_PROPS;
    $('title').textContent = 'GapMap';
    if (view.lat !== undefined || view.item) { await openSharedExplore(view); return; }
    void startExplore();
    maybeWelcome();
  }
  urlOn = true; syncUrl();
}

/** The explore map opened from a link: go where it points (or to the named item), load, and open the item. */
async function openSharedExplore(v: View) {
  const my = ++exploreStartSeq;
  let at = v.lat !== undefined ? { lat: v.lat, lon: v.lon! } : null;
  if (!at && v.item) at = await itemPosition(v.item);
  if (my !== exploreStartSeq) return;
  if (!at) { status(t('view.itemGone', { qid: v.item ?? '' }), 6000); void startExplore(); return; }
  map.jumpTo({ center: [at.lon, at.lat], zoom: v.zoom ?? 17 });
  clearTimeout(loadTimer);
  await load();
  if (my !== exploreStartSeq) return;
  linked = {}; urlOn = true; openLinkedItem(v); syncUrl();
}

const search = mountSearch({
  map, exploring: () => !campaign,
  onOpen: () => { hideSheet(); $('list').hidden = true; $('drawer').hidden = true; $('welcome').hidden = true; },
});

const whoami = api.me().then(r => { user = r.user; devLoginOn = r.devLogin; canUpload = r.canUpload; isAdminUser = !!r.admin; uploadTarget = r.uploadTarget; }).catch(() => {});

// Hook for automated browser checks: development, and the special "e2e" build used by the tests. Never in a real build.
if (import.meta.env.DEV || import.meta.env.MODE === 'e2e') (window as any).__gapmap = { map, items: () => items, showSheet, confetti, maybeWelcome };

// ---- "Nearby": the closest items that still need a photo ----
const LIST_SIZE = 20;

/** Where distances are measured from: the user's GPS position if known, otherwise the map centre. */
function reference(): { pt: { lat: number; lon: number }; fromGps: boolean } {
  if (userPos) return { pt: userPos, fromGps: true };
  const c = map.getCenter();
  return { pt: { lat: c.lat, lon: c.lng }, fromGps: false };
}

function showList() {
  $('drawer').hidden = true;
  const list = $('list');
  hideSheet();
  const { pt, fromGps } = reference();
  const open = items.filter(i => state(i) !== 'done')
    .map(i => ({ i, d: distanceM(pt, i), b: bearing(pt, i) }))
    .sort((a, b) => a.d - b.d).slice(0, LIST_SIZE);
  list.innerHTML = `<div class="list-head"><b>${t(fromGps ? 'list.closestYou' : 'list.closestCentre')}</b>
      <button id="list-close" type="button" aria-label="${t('app.close')}">✕</button></div>
    ${fromGps ? '' : `<div class="hint">${t('list.noGps')} <button class="linkbtn" id="list-gps" type="button">${t('list.useLocation')}</button></div>`}
    ${open.length ? `<ul>${open.map(({ i, d, b }) => `<li><button type="button" data-q="${i.qid}">
        <span class="arrow">${fromGps ? arrow(b) : '•'}</span>
        <span class="nm"><span class="nl">${esc(i.label)}</span><small class="tp"></small></span>
        <span class="ds">${formatDistance(d)}</span></button></li>`).join('')}</ul>`
      : `<div class="hint">${t('list.nothing')}</div>`}`;
  list.hidden = false;
  list.querySelector('#list-close')!.addEventListener('click', () => (list.hidden = true));
  list.querySelector('#list-gps')?.addEventListener('click', locate);
  list.querySelectorAll<HTMLButtonElement>('button[data-q]').forEach(btn => btn.addEventListener('click', () => {
    const it = items.find(x => x.qid === btn.dataset.q)!;
    list.hidden = true;
    showSheet(it, 17);
  }));
  // The list is usable at once; names and kinds follow.
  fetchNamesAndTypes(open.map(o => o.i.qid)).then(found => {
    list.querySelectorAll<HTMLButtonElement>('button[data-q]').forEach(btn => {
      const info = found.get(btn.dataset.q!);
      if (info?.label) btn.querySelector('.nl')!.textContent = info.label;
      if (info) btn.querySelector('.tp')!.textContent = info.type;
    });
  }).catch(() => { /* the names we already have stay */ });
}
let exploreStartSeq = 0;
/**
 * Where the explore map opens: at the visitor's own position when they allow it (nothing is loaded before that is
 * known), otherwise on the quiet countryside view, so Wikidata has almost nothing to send.
 */
async function startExplore() {
  const my = ++exploreStartSeq;
  const open = async (v: { lat: number; lon: number; zoom: number }) => {
    if (my !== exploreStartSeq) return;
    map.jumpTo({ center: [v.lon, v.lat], zoom: v.zoom });
    clearTimeout(loadTimer);                                  // the move would schedule a load; we load right now instead
    await load();
  };
  const known = userPos;
  if (known) return open({ ...known, zoom: 15 });
  let permission: PermissionState = 'prompt';
  try { permission = (await navigator.permissions?.query({ name: 'geolocation' }))?.state ?? 'prompt'; } catch { /* some browsers cannot say */ }
  if (my !== exploreStartSeq) return;
  if (permission !== 'denied' && navigator.geolocation && await acquirePosition()) {
    const fresh = userPos;                                    // (set by acquirePosition)
    if (fresh) return open({ ...fresh, zoom: 15 });
  }
  if (my !== exploreStartSeq) return;
  await open(QUIET_START);
  if (my === exploreStartSeq) status(t('explore.quiet'), 8000);          // after the load, or its "n items" message would hide this one
}

/** One GPS fix, remembered. Resolves either way (null when unavailable), never throws. */
function acquirePosition(timeout = 6000): Promise<boolean> {
  if (userPos || !navigator.geolocation) return Promise.resolve(!!userPos);
  status(t('status.finding'));
  return new Promise(res => navigator.geolocation.getCurrentPosition(p => {
    setPosition(p); followPosition();
    status(''); res(true);
  }, () => { status(''); res(false); }, { enableHighAccuracy: true, timeout, maximumAge: 30000 }));
}

$('nearby-btn').onclick = async () => {
  if (!$('list').hidden) { $('list').hidden = true; return; }
  await acquirePosition();
  showList();
};

/** The big button: jump straight to the closest place that still needs a photo. */
$('gap-btn').onclick = async () => {
  await acquirePosition();
  const { pt } = reference();
  const open = items.filter(i => state(i) !== 'done');
  if (!open.length) return status(t('gap.none'), 3500);
  const best = open.reduce((a, b) => (distanceM(pt, a) <= distanceM(pt, b) ? a : b));
  showSheet(best, 16);
};

/** First visit on the explore map: three short steps, shown once. */
function maybeWelcome() {
  const el = $('welcome');
  let seen = false;
  try { seen = !!localStorage.getItem('gm_welcome'); } catch { /* storage blocked: show it, it only costs a tap */ }
  if (seen) { el.hidden = true; return; }
  el.innerHTML = `<h3>${t('welcome.title')}</h3>
    <ol><li><i>🎯</i>${t('welcome.s1')}</li><li><i>📷</i>${t('welcome.s2')}</li><li><i>🌍</i>${t('welcome.s3')}</li></ol>
    <button class="btn" id="welcome-ok" type="button">${t('welcome.ok')}</button>
    <button class="btn alt" id="welcome-tour" type="button">${t('tour.offer')}</button>`;
  el.hidden = false;
  el.querySelector('#welcome-tour')!.addEventListener('click', tour);
  el.querySelector('#welcome-ok')!.addEventListener('click', () => {
    el.hidden = true;
    try { localStorage.setItem('gm_welcome', '1'); } catch { /* ignore */ }
  });
}
