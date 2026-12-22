import { I18nError, type Lang } from './i18n';

/**
 * Place search for the map, using Photon (https://photon.komoot.io), a geocoder built on OpenStreetMap data.
 * It supports search-as-you-type. Be a good citizen: callers debounce, cancel stale requests, and we cache answers.
 * Note for the privacy page: the search text and the user's IP address go to this third party.
 */
export interface Place {
  name: string;
  /** Where it is, for example "Salamanca, Castilla y León, España". */
  detail: string;
  lat: number;
  lon: number;
  /** west, south, east, north, when the place has an extent (cities, regions) */
  bbox: [number, number, number, number] | null;
  /** coarse kind, used for the icon and for choosing a zoom level */
  kind: 'place' | 'street' | 'nature' | 'landmark' | 'other';
}

const PHOTON = 'https://photon.komoot.io/api/';
/** Photon only knows these result languages. For others (Spanish) we leave it out and get local names. */
const PHOTON_LANGS: Lang[] = ['en', 'de'];

const cache = new Map<string, Place[]>();

function kindOf(key: string, value: string): Place['kind'] {
  if (key === 'place' || key === 'boundary') return 'place';
  if (key === 'highway') return 'street';
  if (key === 'natural' || key === 'waterway' || key === 'landuse') return 'nature';
  if (key === 'tourism' || key === 'historic' || key === 'amenity' || key === 'building' || key === 'leisure') return 'landmark';
  return value === 'city' ? 'place' : 'other';
}

/** `near` biases results towards where the user is looking (Photon uses it to rank, not to filter). */
export async function searchPlaces(query: string, lang: Lang, near: { lat: number; lon: number } | null, signal?: AbortSignal): Promise<Place[]> {
  const q = query.trim();
  if (q.length < 3) return [];
  const key = `${lang}|${q.toLowerCase()}|${near ? `${near.lat.toFixed(1)},${near.lon.toFixed(1)}` : ''}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const params = new URLSearchParams({ q, limit: '6' });
  if (PHOTON_LANGS.includes(lang)) params.set('lang', lang);
  // Bias towards the region being viewed, not the street: zoom 8 keeps "Salamanca" the famous city even when the map is in Madrid.
  if (near) { params.set('lat', String(near.lat)); params.set('lon', String(near.lon)); params.set('zoom', '8'); }
  const r = await fetch(`${PHOTON}?${params}`, { signal });      // plain GET: no custom headers, so no CORS preflight
  if (!r.ok) throw new I18nError('err.http', { host: 'photon.komoot.io', status: r.status });
  const features: any[] = (await r.json()).features ?? [];

  const seen = new Set<string>();
  const places: Place[] = [];
  for (const f of features) {
    const p = f.properties ?? {};
    const [lon, lat] = f.geometry?.coordinates ?? [];
    const name: string = p.name ?? [p.street, p.housenumber].filter(Boolean).join(' ');
    if (!name || typeof lat !== 'number') continue;
    const detail = [p.street && p.name ? [p.street, p.housenumber].filter(Boolean).join(' ') : '', p.district, p.city, p.county, p.state, p.country]
      .filter((x, i, a) => x && x !== name && a.indexOf(x) === i).join(', ');
    const id = `${name}|${detail}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const e = p.extent as number[] | undefined;
    places.push({ name, detail, lat, lon, kind: kindOf(p.osm_key ?? '', p.osm_value ?? ''), bbox: e && e.length === 4 ? [e[0], e[3], e[2], e[1]] : null });
  }
  cache.set(key, places);
  return places;
}
