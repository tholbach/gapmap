import { describe, expect, it } from 'vitest';
import { CAMPAIGN_EDIT_RE, CAMPAIGN_RE, campaignPath, isPrefix } from '../../core/links';

describe('campaign addresses', () => {
  it('reads like a sentence: the organizer picks the opening word, c is the default', () => {
    expect(campaignPath({ slug: 'monuments-in-castilla-y-leon', prefix: 'of' })).toBe('/of/monuments-in-castilla-y-leon');
    expect(campaignPath({ slug: 'castilla-y-la-mancha-cemeteries', prefix: 'in' })).toBe('/in/castilla-y-la-mancha-cemeteries');
    expect(campaignPath({ slug: 'bridges', prefix: 'c' })).toBe('/c/bridges');
    expect(campaignPath({ slug: 'bridges' })).toBe('/c/bridges');
    expect(campaignPath({ slug: 'bridges', prefix: 'evil/..' })).toBe('/c/bridges');        // an unknown word never ends up in an address
  });
  it('knows the words', () => {
    for (const p of ['c', 'of', 'in']) expect(isPrefix(p)).toBe(true);
    for (const p of ['m', 'api', '', 'OF', undefined, 3]) expect(isPrefix(p)).toBe(false);
  });
  it('recognises the three addresses, and their editors, and nothing else', () => {
    expect(CAMPAIGN_RE.exec('/of/abc')?.slice(1)).toEqual(['of', 'abc']);
    expect(CAMPAIGN_RE.exec('/in/abc/')?.slice(1)).toEqual(['in', 'abc']);
    expect(CAMPAIGN_RE.test('/m/abc')).toBe(false);                      // private maps keep their own address
    expect(CAMPAIGN_RE.test('/c/a/b')).toBe(false);
    expect(CAMPAIGN_RE.test('/about')).toBe(false);
    expect(CAMPAIGN_EDIT_RE.exec('/of/abc/edit')?.[1]).toBe('abc');
    expect(CAMPAIGN_EDIT_RE.test('/m/abc/edit')).toBe(false);
  });
});
