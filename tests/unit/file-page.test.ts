import { describe, expect, it } from 'vitest';
import { buildFilePage, TRACKING_CATEGORY, validateMeta } from '../../core/upload';

const meta = (extra: object = {}) => {
  const r = validateMeta({ qid: 'Q101', title: 'Test chapel 2026-05-01', descriptions: [{ lang: 'en', text: 'A chapel' }], licence: 'cc-by-sa-4.0', categories: ['Salamanca'], uncategorized: false, takenAt: '2026-05-01', location: null, ...extra });
  if (!r.ok) throw new Error(r.key);
  return r.meta;
};

describe('the tracking category on every file page', () => {
  it('is always added, after the photographer\'s own categories', () => {
    const page = buildFilePage(meta(), 'ExampleUser');
    expect(TRACKING_CATEGORY).toBe('Uploaded with GapMap');
    expect(page.trimEnd().endsWith('[[Category:Salamanca]]\n[[Category:Uploaded with GapMap]]')).toBe(true);
  });

  it('is added when the photographer chose "I don\'t know a category", next to the Uncategorized template', () => {
    const page = buildFilePage(meta({ categories: [], uncategorized: true }), 'ExampleUser', new Date(2026, 4, 5));
    expect(page).toContain('{{Uncategorized|year=2026|month=May|day=5}}');
    expect(page).toContain('[[Category:Uploaded with GapMap]]');
  });

  it('is never written twice, however the photographer spells it', () => {
    const page = buildFilePage(meta({ categories: ['Salamanca', 'uploaded_with GapMap', 'Category:Uploaded with GapMap'] }), 'ExampleUser');
    expect(page.match(/Uploaded with GapMap/g)).toHaveLength(1);
    expect(page).toContain('[[Category:Salamanca]]');
  });
});
