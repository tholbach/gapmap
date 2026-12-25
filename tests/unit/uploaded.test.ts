import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Item } from '../../core/types';
import { applyUploads, rememberUpload } from '../../src/uploaded';

const DAY = 24 * 3600 * 1000;
const item = (qid: string, have: Record<string, string> = {}): Item => ({ qid, label: qid, lat: 0, lon: 0, have });
let store: Record<string, string>;
beforeEach(() => {
  store = {};
  vi.stubGlobal('localStorage', { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; }, removeItem: (k: string) => { delete store[k]; } });
});

describe('places just uploaded for', () => {
  it('shows a remembered place as having an image, and leaves the others alone', () => {
    rememberUpload('Q1', 'Chapel.jpg');
    const items = [item('Q1'), item('Q2')];
    expect(applyUploads(items)).toBe(1);
    expect(items[0].have.P18).toBe('Chapel.jpg');
    expect(items[1].have.P18).toBeUndefined();
  });

  it('can be applied again and again to the same list without losing the entry', () => {
    rememberUpload('Q1', 'Chapel.jpg');
    const items = [item('Q1')];
    expect(applyUploads(items)).toBe(1);
    expect(applyUploads(items)).toBe(0);                                           // already marked, nothing new
    expect(JSON.parse(store.gm_uploaded)).toHaveProperty('Q1');                     // and still remembered for after a reload
    const reloaded = [item('Q1')];
    expect(applyUploads(reloaded)).toBe(1);
    expect(reloaded[0].have.P18).toBe('Chapel.jpg');
  });

  it('forgets a place once the data shows an image itself, and keeps the data\'s own file name', () => {
    rememberUpload('Q1', 'Mine.jpg');
    const items = [item('Q1', { P18: 'Theirs.jpg' })];
    expect(applyUploads(items)).toBe(0);
    expect(items[0].have.P18).toBe('Theirs.jpg');
    expect(JSON.parse(store.gm_uploaded)).toEqual({});
  });

  it('forgets entries after two days', () => {
    rememberUpload('Q1', 'Old.jpg', Date.now() - 3 * DAY);
    rememberUpload('Q2', 'New.jpg', Date.now() - DAY);
    const items = [item('Q1'), item('Q2')];
    expect(applyUploads(items)).toBe(1);
    expect(items[0].have.P18).toBeUndefined();
    expect(items[1].have.P18).toBe('New.jpg');
  });

  it('copes with a broken or missing store', () => {
    store.gm_uploaded = '{not json';
    expect(applyUploads([item('Q1')])).toBe(0);
    store.gm_uploaded = '{"Q1":"nonsense","Q2":{"file":"x.jpg","at":"soon"}}';
    expect(applyUploads([item('Q1'), item('Q2')])).toBe(0);
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } });
    expect(() => rememberUpload('Q1', 'a.jpg')).not.toThrow();
    expect(applyUploads([item('Q1')])).toBe(0);
  });
});
