import { describe, expect, it } from 'vitest';
import { isMapPath, parseView, viewQuery } from '../../core/view';

describe('shareable views', () => {
  it('reads position, zoom and item', () => {
    expect(parseView('?lat=40.4168&lon=-3.7038&z=16.5&item=Q101')).toEqual({ lat: 40.4168, lon: -3.7038, zoom: 16.5, item: 'Q101' });
    expect(parseView('?item=q42')).toEqual({ item: 'Q42' });
    expect(parseView('')).toEqual({});
  });
  it('drops anything odd instead of trusting it', () => {
    expect(parseView('?lat=91&lon=0')).toEqual({});
    expect(parseView('?lat=40&lon=')).toEqual({});             // half a position is no position
    expect(parseView('?lat=40')).toEqual({});
    expect(parseView('?lat=abc&lon=1e3&z=NaN')).toEqual({});
    expect(parseView('?z=99')).toEqual({});
    expect(parseView('?item=Q1;DROP')).toEqual({});
    expect(parseView('?item=P18')).toEqual({});
    expect(parseView('?item=<script>')).toEqual({});
    expect(parseView('?item=Q0')).toEqual({});
  });
  it('writes a short query and reads its own output back', () => {
    const v = { lat: 40.41680123, lon: -3.70380456, zoom: 16.54, item: 'Q101' };
    expect(viewQuery(v)).toBe('?lat=40.41680&lon=-3.70380&z=16.5&item=Q101');
    expect(parseView(viewQuery(v))).toEqual({ lat: 40.4168, lon: -3.7038, zoom: 16.5, item: 'Q101' });
    expect(viewQuery({})).toBe('');
    expect(viewQuery({ item: 'Q5' })).toBe('?item=Q5');
  });
  it('knows which pages carry a view', () => {
    for (const p of ['/', '/c/monuments', '/c/monuments/', '/m/abc123']) expect(isMapPath(p)).toBe(true);
    for (const p of ['/about', '/new', '/campaigns', '/maps', '/c/monuments/edit', '/c/a/b']) expect(isMapPath(p)).toBe(false);
  });
});
