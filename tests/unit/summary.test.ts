import { describe, expect, it } from 'vitest';

process.env.BASE_URL = 'http://localhost:5173';
const { editSummary } = await import('../../server/summary');

describe('the edit summary', () => {
  it('names the tool and, on a real https address, points to its about page', () => {
    expect(editSummary('Uploaded', { base: 'https://gapmap.example.org/' })).toBe('Uploaded with GapMap (https://gapmap.example.org/about)');
    expect(editSummary('Added image', { base: 'https://gapmap.example.org' })).toBe('Added image with GapMap (https://gapmap.example.org/about)');
  });
  it('never mentions a local or insecure address', () => {
    for (const base of ['http://localhost:5173', 'https://localhost', 'http://127.0.0.1:8787', 'http://gapmap.example.org', 'https://my-pc.local', 'not a url', '']) {
      expect(editSummary('Uploaded', { base, wikiPage: '' }), base).toBe('Uploaded with GapMap');
    }
  });
  it('prefers a link to the tool page on the wiki when one is configured', () => {
    expect(editSummary('Uploaded', { base: 'https://gapmap.example.org', wikiPage: 'Commons:GapMap' })).toBe('Uploaded with [[Commons:GapMap|GapMap]]');
    expect(editSummary('Uploaded', { wikiPage: 'Commons:Uploaded_with_GapMap' })).toBe('Uploaded with [[Commons:Uploaded with GapMap|GapMap]]');
  });
  it('ignores a wiki page name that could inject markup', () => {
    for (const wikiPage of ['Evil]] [[Other', 'a|b', '{{x}}', '<b>x</b>', 'x#y', 'x'.repeat(101), 'line\nbreak']) {
      expect(editSummary('Uploaded', { base: 'http://localhost', wikiPage }), wikiPage).toBe('Uploaded with GapMap');
    }
  });
});
