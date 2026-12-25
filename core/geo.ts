export { distanceM } from './commons';

type Pt = { lat: number; lon: number };
const rad = (d: number) => (d * Math.PI) / 180;

/** Initial compass bearing from a to b in degrees (0 = north, 90 = east). */
export function bearing(a: Pt, b: Pt): number {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

const ARROWS = ['↑', '↗', '→', '↘', '↓', '↙', '←', '↖'];
export const arrow = (deg: number) => ARROWS[Math.round(deg / 45) % 8];

export const formatDistance = (m: number) => (m < 950 ? `${Math.round(m / 10) * 10 || 10} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`);

/** A link that opens the platform's maps app with directions to the point. Only used when the user taps it. */
export function directionsUrl(to: Pt, label: string, ua = navigator.userAgent): string {
  const ll = `${to.lat},${to.lon}`;
  if (/iPhone|iPad|iPod/.test(ua)) return `https://maps.apple.com/?daddr=${ll}&q=${encodeURIComponent(label)}`;
  if (/Android/.test(ua)) return `geo:${ll}?q=${ll}(${encodeURIComponent(label)})`;
  return `https://www.openstreetmap.org/directions?route=%3B${ll}#map=17/${to.lat}/${to.lon}`;
}

/**
 * The map view that shows all of these points on a phone-sized screen: the centre of their bounding box and the zoom
 * that fits it (with room for the header and the buttons). Used as the opening view of "show all places" campaigns.
 */
export function dataView(points: { lat: number; lon: number }[], screen = { w: 400, h: 700 }): { lat: number; lon: number; zoom: number } {
  if (!points.length) return { lat: 0, lon: 0, zoom: 2 };
  const lats = points.map(p => p.lat), lons = points.map(p => p.lon);
  const [south, north, west, east] = [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)];
  const lat = (south + north) / 2, lon = (west + east) / 2;
  const merc = (deg: number) => Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, deg)) * Math.PI) / 360));    // north-south position on a web map
  const lonSpan = east - west, ySpan = merc(north) - merc(south);
  const availW = Math.max(100, screen.w - 120), availH = Math.max(100, screen.h - 240);                                      // minus padding, header and buttons
  // The world is 512 * 2^zoom pixels wide on a MapLibre map.
  const zx = lonSpan > 0 ? Math.log2((availW * 360) / (512 * lonSpan)) : 20;
  const zy = ySpan > 0 ? Math.log2((availH * 2 * Math.PI) / (512 * ySpan)) : 20;
  const zoom = Math.max(2, Math.min(15, Math.floor(Math.min(zx, zy) * 2) / 2));                                              // half steps, never closer than a street
  return { lat: +lat.toFixed(5), lon: +lon.toFixed(5), zoom };
}
