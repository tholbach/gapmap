/**
 * A shareable map view, kept in the address bar: where the map looks (lat, lon, zoom) and which item is open.
 * It rides on whatever page is open, so the same link shape works on the explore map, on a campaign (/c/<slug>, /of/<slug>, /in/<slug>)
 * and on a private map (/m/<slug>):
 *   /?lat=40.41680&lon=-3.70380&z=16.5&item=Q101
 *   /c/monuments?item=Q101
 * Everything in a link is untrusted input, so each part is checked and anything odd is dropped.
 */
export interface View { lat?: number; lon?: number; zoom?: number; item?: string }

const QID = /^Q[1-9]\d{0,12}$/;
const num = (s: string | null, min: number, max: number): number | undefined => {
  if (s === null || !/^-?\d{1,3}(\.\d{1,8})?$/.test(s.trim())) return undefined;
  const n = Number(s);
  return n >= min && n <= max ? n : undefined;
};

export function parseView(search: string): View {
  const q = new URLSearchParams(search);
  const lat = num(q.get('lat'), -90, 90), lon = num(q.get('lon'), -180, 180);
  const zoom = num(q.get('z'), 0, 22);
  const item = (q.get('item') ?? '').trim().toUpperCase();
  const v: View = {};
  if (lat !== undefined && lon !== undefined) { v.lat = lat; v.lon = lon; }      // a position needs both halves
  if (zoom !== undefined) v.zoom = zoom;
  if (QID.test(item)) v.item = item;
  return v;
}

/** The query string for a view ("" when there is nothing to say). Coordinates to about a metre, zoom to a tenth. */
export function viewQuery(v: View): string {
  const q: string[] = [];
  if (v.lat !== undefined && v.lon !== undefined) q.push(`lat=${v.lat.toFixed(5)}`, `lon=${v.lon.toFixed(5)}`);
  if (v.zoom !== undefined) q.push(`z=${+v.zoom.toFixed(1)}`);
  if (v.item) q.push(`item=${v.item}`);
  return q.length ? `?${q.join('&')}` : '';
}

/** Only these pages show the map and so carry a view: the explore map, a campaign and a private map. */
export const isMapPath = (path: string) => path === '/' || /^\/(?:c|of|in|m)\/[^/]+\/?$/.test(path);
