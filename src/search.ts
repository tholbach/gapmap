import type * as maplibregl from 'maplibre-gl';
import { searchPlaces, type Place } from '../core/geocode';
import { getLang, t } from '../core/i18n';

const ICON: Record<Place['kind'], string> = { place: '🏙️', street: '🛣️', nature: '⛰️', landmark: '🏛️', other: '📍' };
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/**
 * Place search over the map. Type, pick a result, the map flies there.
 * Requests are debounced and cancelled when superseded, so the search service sees at most one request per pause in typing.
 */
export function mountSearch(o: { map: maplibregl.Map; exploring: () => boolean; onOpen: () => void }) {
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const panel = $('search-panel'), input = $<HTMLInputElement>('search-input'), list = $('search-results'), btn = $('search-btn');
  input.placeholder = t('search.ph');
  let results: Place[] = [], active = -1, timer: number | undefined, ctl: AbortController | null = null, seq = 0, lastRun = '';

  const close = () => { panel.hidden = true; clearTimeout(timer); ctl?.abort(); input.blur(); };
  const open = () => { o.onOpen(); panel.hidden = false; input.focus(); input.select(); };

  function render(note = '') {
    list.innerHTML = note ? `<li class="note">${esc(note)}</li>` : results.map((p, i) =>
      `<li role="option" aria-selected="${i === active}"><button type="button" data-i="${i}" class="${i === active ? 'on' : ''}">
        <span class="ico">${ICON[p.kind]}</span><span class="txt"><b>${esc(p.name)}</b>${p.detail ? `<span class="sub">${esc(p.detail)}</span>` : ''}</span></button></li>`).join('');
    list.querySelectorAll<HTMLButtonElement>('button[data-i]').forEach(b => b.addEventListener('click', () => pick(results[+b.dataset.i!])));
  }

  function pick(p: Place) {
    close();
    const minZoom = o.exploring() ? 12.5 : 0;           // the explore map only loads items from zoom 12 on
    let zoom = p.kind === 'street' ? 16 : p.kind === 'place' ? 13 : 17;
    let center: [number, number] = [p.lon, p.lat];
    if (p.bbox) {
      const cam = o.map.cameraForBounds([[p.bbox[0], p.bbox[1]], [p.bbox[2], p.bbox[3]]], { padding: 40, maxZoom: 16 });
      if (cam?.center && cam.zoom !== undefined) { const c = cam.center as maplibregl.LngLatLike & { lng: number; lat: number }; center = [c.lng, c.lat]; zoom = cam.zoom; }
    }
    o.map.flyTo({ center, zoom: Math.max(zoom, minZoom), essential: true });
    input.value = '';
  }

  async function run() {
    const q = input.value.trim();
    ctl?.abort();
    if (q.length < 3) { results = []; active = -1; render(); return; }
    const my = ++seq, c = ctl = new AbortController();
    panel.classList.add('busy');
    try {
      const ctr = o.map.getCenter();
      const found = await searchPlaces(q, getLang(), { lat: ctr.lat, lon: ctr.lng }, c.signal);
      if (my !== seq) return;
      results = found; active = found.length ? 0 : -1; lastRun = q;
      render(found.length ? '' : t('search.none'));
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
      results = []; render(t('search.error'));
    } finally { if (my === seq) panel.classList.remove('busy'); }
  }

  btn.addEventListener('click', () => (panel.hidden ? open() : close()));
  $('search-close').addEventListener('click', close);
  input.addEventListener('input', () => { clearTimeout(timer); timer = window.setTimeout(run, 280); });
  input.addEventListener('keydown', async e => {
    if (e.key === 'Escape') return close();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!results.length) return;
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
      render(); list.querySelector('button.on')?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(timer);
      if (panel.classList.contains('busy') || input.value.trim() !== lastRun) await run();   // Enter before the pause: search now
      if (results[active]) pick(results[active]);
    }
  });
  o.map.on('click', () => { if (!panel.hidden) close(); });

  return { close };
}
