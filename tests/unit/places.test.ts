import { describe, expect, it } from 'vitest';
import { MAX_LISTED, placesBlock } from '../../server/places';

const base = 'https://gapmap.example.org';
const camp = { slug: 'mills', prefix: 'of' as const, title: 'Mills', description: 'Old mills.', props: ['P18'] };
const item = (n: number, label: string, photo = false) => ({ qid: `Q${n}`, label, lat: 40, lon: -4, have: photo ? { P18: 'x.jpg' } : {} as Record<string, string> });
const data = (html: string) => JSON.parse(/<script type="application\/ld\+json">(.*)<\/script>/s.exec(html)![1]);

describe('the campaign as text in its page', () => {
  it('names title, description, how many need a photo, and the places without a photo first', () => {
    const html = placesBlock(base, camp, [item(1, 'Has one', true), item(2, 'Needs one')]);
    expect(html).toContain('<h1>Mills</h1>');
    expect(html).toContain('<p>Old mills.</p>');
    expect(html).toContain('2 places, 1 still need a photo');
    expect(html.indexOf('Needs one')).toBeLessThan(html.indexOf('Has one'));
    expect(html).toContain('href="https://www.wikidata.org/wiki/Q2"');
    expect(data(html)).toMatchObject({ '@type': 'CollectionPage', url: `${base}/of/mills`, mainEntity: { numberOfItems: 2 } });
  });

  it('cannot be broken out of by a hostile title or label', () => {
    const evil = '</script><img src=x onerror=alert(1)>';
    const html = placesBlock(base, { ...camp, title: evil, description: evil }, [item(1, evil)]);
    expect(html).not.toContain('<img');
    expect((html.match(/<\/script>/g) ?? []).length).toBe(1);
    expect(data(html).name).toBe(evil);                                          // the data itself is unchanged
  });

  it('limits a large campaign, and works before there are any items', () => {
    const many = Array.from({ length: MAX_LISTED + 20 }, (_, i) => item(i + 1, `Place ${i}`));
    const html = placesBlock(base, camp, many);
    expect((html.match(/<li>/g) ?? []).length).toBe(MAX_LISTED);
    expect(data(html).mainEntity.itemListElement).toHaveLength(100);
    const empty = placesBlock(base, camp, []);
    expect(empty).toContain('<h1>Mills</h1>');
    expect(empty).not.toContain('<ul>');
  });
});
