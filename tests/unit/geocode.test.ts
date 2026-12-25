import { afterEach, describe, expect, it, vi } from 'vitest';
import { searchPlaces } from '../../core/geocode';

const features = [
  { geometry: { coordinates: [-5.66, 40.96] }, properties: { name: 'Salamanca', osm_key: 'place', osm_value: 'city', state: 'Castilla y León', country: 'España', extent: [-5.73, 40.99, -5.62, 40.91] } },
  { geometry: { coordinates: [-5.66, 40.96] }, properties: { name: 'Salamanca', osm_key: 'place', osm_value: 'city', state: 'Castilla y León', country: 'España' } },   // duplicate
  { geometry: { coordinates: [-3.7, 40.4] }, properties: { name: 'Calle Mayor', osm_key: 'highway', osm_value: 'residential', city: 'Madrid', country: 'España' } },
  { geometry: { coordinates: [0, 0] }, properties: { osm_key: 'amenity' } },                                                             // no name
];

function stubFetch() {
  const urls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { urls.push(url); return { ok: true, json: async () => ({ features }) }; }));
  return urls;
}
afterEach(() => vi.unstubAllGlobals());

describe('searchPlaces (Photon)', () => {
  it('does not ask for fewer than 3 characters', async () => {
    const urls = stubFetch();
    expect(await searchPlaces('Sa', 'en', null)).toEqual([]);
    expect(urls).toHaveLength(0);
  });

  it('maps results, drops duplicates and nameless entries, and orders the bounding box west, south, east, north', async () => {
    stubFetch();
    const found = await searchPlaces('Salamanca', 'en', null);
    expect(found.map(p => p.name)).toEqual(['Salamanca', 'Calle Mayor']);
    expect(found[0]).toMatchObject({ lat: 40.96, lon: -5.66, kind: 'place', detail: 'Castilla y León, España', bbox: [-5.73, 40.91, -5.62, 40.99] });
    expect(found[1]).toMatchObject({ kind: 'street', bbox: null, detail: 'Madrid, España' });
  });

  it('sends the language only when Photon knows it, and biases towards the region', async () => {
    const urls = stubFetch();
    await searchPlaces('Berlin', 'de', { lat: 40.4, lon: -3.7 });
    await searchPlaces('Berlin', 'es', { lat: 40.4, lon: -3.7 });
    const [de, es] = urls.map(u => new URL(u).searchParams);
    expect(de.get('lang')).toBe('de');
    expect(es.has('lang')).toBe(false);                    // Photon answers 400 for Spanish
    expect(de.get('zoom')).toBe('8');
    expect(de.get('lat')).toBe('40.4');
    expect(de.get('limit')).toBe('6');
  });

  it('sends a plain GET with no custom headers (so the browser needs no CORS preflight)', async () => {
    stubFetch();
    await searchPlaces('Valladolid', 'en', null);
    const init = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(init?.headers).toBeUndefined();
  });

  it('caches repeated searches', async () => {
    const urls = stubFetch();
    await searchPlaces('Segovia', 'en', null);
    await searchPlaces('segovia ', 'en', null);
    expect(urls).toHaveLength(1);
  });

  it('turns a failed answer into an error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 429 })));
    await expect(searchPlaces('Burgos', 'en', null)).rejects.toThrow(/429/);
  });
});
