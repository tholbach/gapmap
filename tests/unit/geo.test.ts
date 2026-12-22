import { describe, expect, it } from 'vitest';
import { arrow, bearing, directionsUrl, distanceM, formatDistance } from '../../core/geo';

const salamanca = { lat: 40.9701, lon: -5.6635 };
const madrid = { lat: 40.4168, lon: -3.7038 };

describe('geo helpers', () => {
  it('measures distance in metres', () => {
    expect(distanceM(salamanca, salamanca)).toBe(0);
    expect(distanceM(salamanca, madrid) / 1000).toBeGreaterThan(160);
    expect(distanceM(salamanca, madrid) / 1000).toBeLessThan(180);
  });

  it('gives compass bearings and arrows', () => {
    expect(Math.round(bearing({ lat: 0, lon: 0 }, { lat: 1, lon: 0 }))).toBe(0);      // north
    expect(Math.round(bearing({ lat: 0, lon: 0 }, { lat: 0, lon: 1 }))).toBe(90);     // east
    expect(arrow(0)).toBe('↑'); expect(arrow(90)).toBe('→'); expect(arrow(180)).toBe('↓'); expect(arrow(270)).toBe('←'); expect(arrow(359)).toBe('↑');
  });

  it('formats distances for people', () => {
    expect(formatDistance(4)).toBe('10 m');          // never "0 m"
    expect(formatDistance(120)).toBe('120 m');
    expect(formatDistance(1500)).toBe('1.5 km');
    expect(formatDistance(25000)).toBe('25 km');
  });

  it('builds directions links for the right platform', () => {
    const to = { lat: 40.5, lon: -5.5 };
    expect(directionsUrl(to, 'Café', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)')).toMatch(/^https:\/\/maps\.apple\.com\/.*daddr=40\.5,-5\.5/);
    expect(directionsUrl(to, 'Café', 'Mozilla/5.0 (Linux; Android 14)')).toMatch(/^geo:40\.5,-5\.5\?q=40\.5,-5\.5\(Caf%C3%A9\)$/);
    expect(directionsUrl(to, 'x', 'Mozilla/5.0 (X11; Linux x86_64)')).toContain('openstreetmap.org/directions');
  });
});
