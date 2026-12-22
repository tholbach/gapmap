import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');

describe('index.html (what the browser shows before any script has run)', () => {
  it('gives every inline icon a fixed size, so none can flash up huge while the page loads', () => {
    const svgs = html.match(/<svg\b[^>]*>/g) ?? [];
    expect(svgs.length).toBeGreaterThan(5);
    for (const tag of svgs) {
      expect(tag, tag).toMatch(/\bwidth="\d+"/);
      expect(tag, tag).toMatch(/\bheight="\d+"/);
    }
  });

  it('loads the stylesheet as a normal link (not by a script that runs later), and uses no inline styles', () => {
    expect(html).toMatch(/<link rel="stylesheet" href="\/src\/style\.css">/);
    expect(html).not.toMatch(/\sstyle="/);
    expect(html).not.toMatch(/<style[\s>]/);
  });
});
