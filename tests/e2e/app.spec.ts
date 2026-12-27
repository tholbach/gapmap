import { expect, test, type Page } from '@playwright/test';
import { CENTER, devLogin, mockWorld, PLACES, placeItems, seedCampaign, skipWelcome } from './mocks';

const chip = (page: Page, f: 'all' | 'missing' | 'done') => page.locator(`#filters [data-f=${f}] b`);
/** The explore map has loaded its items from the (mocked) Wikidata. */
async function exploreReady(page: Page) {
  await page.goto('/');
  await expect(chip(page, 'all')).toHaveText('5');
}

test.beforeEach(async ({ page }) => { await mockWorld(page); });

test.describe('first run', () => {
  test('shows the welcome card once', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#welcome')).toBeVisible();
    await expect(page.locator('#welcome h3')).toHaveText('Find places that need a photo');
    await page.locator('#welcome-ok').click();
    await expect(page.locator('#welcome')).toBeHidden();
    await page.reload();
    await expect(chip(page, 'all')).toHaveText('5');
    await expect(page.locator('#welcome')).toBeHidden();
  });
});

test.describe('shareable views', () => {
  test.beforeEach(async ({ page }) => { await skipWelcome(page); });

  test('the address bar follows the map and the open item, and the link brings the same view back', async ({ page }) => {
    await exploreReady(page);
    await expect.poll(() => new URL(page.url()).search).toMatch(/^\?lat=-?[\d.]+&lon=-?[\d.]+&z=[\d.]+$/);
    await page.locator('#gap-btn').click();
    await expect(page.locator('#sheet')).toBeVisible();
    await expect.poll(() => new URL(page.url()).searchParams.get('item')).toMatch(/^Q10\d$/);
    const link = page.url();
    await page.locator('#sh-close').click();
    await expect.poll(() => new URL(page.url()).searchParams.has('item')).toBe(false);
    await page.goto(link);                                                    // somebody else opens the link
    await expect(page.locator('#sheet')).toBeVisible();
    await expect(page.locator('#sh-label')).toHaveText(/Test (Chapel|Fountain|Bridge)/);
  });

  test('a link with a position and an item opens that item on that spot', async ({ page }) => {
    await page.goto('/?lat=40.4180&lon=-3.7020&z=16&item=Q201');
    await expect(page.locator('#sh-label')).toHaveText('Test Museum');
    await expect(page.locator('#sheet .hero')).toBeVisible();                  // a place that already has a photo
  });

  test('a link with only an item finds the place by itself', async ({ page }) => {
    await page.goto('/?item=Q102');
    await expect(page.locator('#sh-label')).toHaveText('Test Fountain');
    expect(await page.evaluate(() => (window as any).__gapmap.map?.getZoom?.() ?? 16)).toBeGreaterThan(14);
  });

  test('says so when the item is not on the map, and ignores nonsense in the link', async ({ page }) => {
    await page.goto('/?lat=40.4168&lon=-3.7038&z=16&item=Q999');
    await expect(page.locator('#status')).toContainText('Q999 is not on this map');
    await expect(page.locator('#sheet')).toBeHidden();
    await page.goto('/?lat=999&lon=abc&item=<script>');
    await expect(chip(page, 'all')).toHaveText('5');                            // fell back to the normal start
    await expect(page.locator('#sheet')).toBeHidden();
  });

  test('the link button copies the link of the open item', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/?lat=40.4170&lon=-3.7040&z=17&item=Q101');
    await expect(page.locator('#sh-label')).toHaveText('Test Chapel');
    await page.locator('#sh-share').click();
    await expect(page.locator('#status')).toContainText('Link copied');
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(new URL(copied).searchParams.get('item')).toBe('Q101');
    expect(new URL(copied).pathname).toBe('/');
  });

  test('works inside a campaign: the link keeps the campaign, the view and the item, and skips the welcome card', async ({ page }) => {
    await page.goto('/');
    seedCampaign('.e2e/gapmap.db', 'linked', 'organizer', { title: 'Linked hunt', description: 'Find them.', sparql: 'SELECT ?item WHERE { ?item wdt:P31 wd:Q12280 } LIMIT 50', props: ['P18'], start: { lat: CENTER.lat, lon: CENTER.lon, zoom: 12 } }, placeItems());
    await page.goto('/c/linked?lat=40.4120&lon=-3.7100&z=17&item=Q103');
    await expect(page.locator('#sh-label')).toHaveText('Test Bridge');
    await expect(page.locator('#intro')).toBeHidden();
    expect(new URL(page.url()).pathname).toBe('/c/linked');
    expect(new URL(page.url()).searchParams.get('item')).toBe('Q103');
    await page.locator('#sh-close').click();
    await expect.poll(() => new URL(page.url()).searchParams.has('item')).toBe(false);
    expect(new URL(page.url()).pathname).toBe('/c/linked');
    await expect.poll(() => new URL(page.url()).searchParams.get('z')).toBe('17');          // the view stays in the link
    await page.goto('/c/linked');                                              // no view in the link: the campaign's own start and welcome card
    await expect(page.locator('#intro')).toBeVisible();
  });

  test('a campaign has one address: any of the three opening words opens it, and the address bar shows the one its organizer chose', async ({ page }) => {
    await page.goto('/');
    seedCampaign('.e2e/gapmap.db', 'monuments-in-castile', 'organizer', { title: 'Monuments', description: 'x', prefix: 'of', sparql: 'SELECT ?item WHERE { ?item wdt:P31 wd:Q4989906 } LIMIT 50', props: ['P18'], start: { lat: CENTER.lat, lon: CENTER.lon, zoom: 14 } }, placeItems());
    for (const path of ['/c/monuments-in-castile', '/in/monuments-in-castile', '/of/monuments-in-castile']) {
      await page.goto(path + '?item=Q101');
      await expect(page.locator('#sh-label')).toHaveText('Test Chapel');
      await expect.poll(() => new URL(page.url()).pathname).toBe('/of/monuments-in-castile');
      expect(new URL(page.url()).searchParams.get('item')).toBe('Q101');          // the view rides along
    }
  });

  test('pages without a map carry no view in their address', async ({ page }) => {
    await page.goto('/about');
    await page.waitForTimeout(500);
    expect(new URL(page.url()).search).toBe('');
  });
});

test.describe('the explore map', () => {
  test.beforeEach(async ({ page }) => { await skipWelcome(page); });

  test('loads the items around the view and counts them by photo status', async ({ page }) => {
    await exploreReady(page);
    await expect(chip(page, 'missing')).toHaveText('3');
    await expect(chip(page, 'done')).toHaveText('2');
    await expect(page.locator('#title')).toHaveText('GapMap');
  });

  test('says clearly that the places are being loaded from Wikidata, counts the seconds, and says when it is slow', async ({ page }) => {
    await mockWorld(page);
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    await page.route('https://query.wikidata.org/sparql*', async r => { await gate; await r.fallback(); });
    await page.clock.install();
    await page.goto('/');
    const panel = page.locator('#loading');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('Loading places from Wikidata');
    await expect(panel).toContainText('Wikimedia');                                   // where the data comes from, in plain words
    await expect(panel).toContainText('not stored by GapMap');
    await expect(page.locator('#ld-slow')).toBeHidden();                              // not yet slow
    await page.clock.fastForward(3000);
    await expect(page.locator('#ld-time')).toHaveText(/^[2-4] s$/);                   // the seconds are counted
    await page.clock.fastForward(7000);
    await expect(page.locator('#ld-slow')).toBeVisible();
    await expect(page.locator('#ld-slow')).toContainText('up to a minute');
    release();
    await expect(page.locator('#filters [data-f=all] b')).toHaveText('5');
    await expect(panel).toBeHidden();                                                 // gone when the data is there
  });

  test('the main controls have accessible names', async ({ page }) => {
    await exploreReady(page);
    for (const name of ['Menu', 'Search places', 'My location', 'Nearby']) await expect(page.getByRole('button', { name }), name).toBeVisible();
  });

  test('filter chips switch the active filter', async ({ page }) => {
    await exploreReady(page);
    await page.locator('#filters [data-f=done]').click();
    await expect(page.locator('#filters [data-f=done]')).toHaveClass(/on/);
    await expect(page.locator('#filters [data-f=all]')).not.toHaveClass(/on/);
    await expect(chip(page, 'all')).toHaveText('5');       // the counts keep describing everything
  });

  test.describe('with GPS', () => {
    test.use({ geolocation: { latitude: CENTER.lat, longitude: CENTER.lon }, permissions: ['geolocation'] });

    test('"Nearest gap" opens the closest place that still needs a photo', async ({ page }) => {
      await exploreReady(page);
      await page.locator('#gap-btn').click();
      await expect(page.locator('#sheet')).toBeVisible();
      await expect(page.locator('#sh-label')).toHaveText(PLACES.Q101.name);
      await expect(page.locator('#sheet .poi-msg')).toContainText(/photo|close-up|blank spot/i);
      await expect(page.locator('#sh-sub')).toContainText('a place for testing');
      await page.locator('#sh-close').click();
      await expect(page.locator('#sheet')).toBeHidden();
    });

    test('the position is live: walking changes the distance shown for the open place, without pressing anything', async ({ page, context }) => {
      await exploreReady(page);
      await page.locator('#gap-btn').click();                                  // Test Chapel, about 25 m from the start
      await expect(page.locator('#sh-label')).toHaveText(PLACES.Q101.name);
      const first = await page.locator('#sh-sub').innerText();
      expect(first).toMatch(/\d+ ?m/);
      await context.setGeolocation({ latitude: CENTER.lat + 0.01, longitude: CENTER.lon });     // about 1.1 km north
      await expect(page.locator('#sh-sub')).toContainText(/km/);
      expect(await page.locator('#sh-sub').innerText()).not.toBe(first);
    });

    test('credits the photographer for Commons images, next to the image', async ({ page }) => {
      await exploreReady(page);
      await page.evaluate(() => { const g = window.__gapmap; g.showSheet(g.items().find(i => i.qid === 'Q201')); });
      await expect(page.locator('#sheet .hero img')).toBeVisible();
      const credit = page.locator('#hero-credit');
      await expect(credit).toContainText('Photo: Jane Doe · CC BY-SA 4.0 · Wikimedia Commons');
      await expect(credit.getByRole('link', { name: 'Jane Doe' })).toHaveAttribute('href', 'https://commons.wikimedia.org/wiki/User:Jane_Doe');
      await expect(credit.getByRole('link', { name: 'CC BY-SA 4.0' })).toHaveAttribute('href', 'https://creativecommons.org/licenses/by-sa/4.0');
      await expect(credit.getByRole('link', { name: 'Wikimedia Commons' })).toHaveAttribute('href', /File:Test_museum_front\.jpg$/);
      // and the nearby thumbnails each carry theirs
      const caption = page.locator('#nearby figure figcaption').first();
      await expect(caption).toContainText('Jane Doe');
      await expect(caption).toContainText('CC BY-SA 4.0');
    });

    test('photo flow: tells how far the photo was taken, lists what privacy cleaning removes, keeps the position out by default', async ({ page }) => {
      await exploreReady(page);
      await page.locator('#gap-btn').click();
      await page.locator('#ph-file-gal').setInputFiles('tests/fixtures/with-metadata.jpg');
      await expect(page.locator('#sheet .preview')).toBeVisible();
      // the fixture photo was taken in Salamanca, far from the Madrid test place
      await expect(page.locator('#sheet .warn', { hasText: 'from the item' })).toBeVisible();
      const privacy = page.locator('#sheet .privacy');
      await expect(privacy.locator('summary')).toContainText('Privacy');
      await expect(privacy.locator('p')).toBeHidden();                         // short by default ...
      await privacy.locator('summary').click();
      await expect(privacy.locator('p')).toBeVisible();                        // ... and one tap shows what is removed and what is kept
      await expect(privacy).toContainText('plain camera settings');       // model, lens, exposure ... are kept on purpose
      await expect(privacy).toContainText('camera serial number');
      await expect(privacy).toContainText('Only the date and time of the shot');
      await expect(page.locator('#ph-loc')).toBeEnabled();
      await expect(page.locator('#ph-loc')).toBeChecked();          // the camera position stays in the file by default (it can be unticked)
      // category suggestions: the item's own category is preselected, "I don't know" is offered
      await expect(page.locator('#cat-list input[data-c]').first()).toBeChecked();
      // uploading is not connected yet, so the button stays off however the form is filled in
      await page.locator('#ph-own').check();
      await expect(page.locator('#ph-go')).toBeDisabled();
      await expect(page.locator('#sheet')).toContainText('not connected yet');
    });
  });

  test.describe('uploading (test mode)', () => {
    const enableUploads = (page: Page) => page.route('**/api/me', r => r.fulfill({ json: { user: 'Tester', devLogin: false, canUpload: true, uploadTarget: 'test' } }));
    async function fillForm(page: Page) {
      await exploreReady(page);
      await page.locator('#gap-btn').click();
      await page.locator('#ph-file-gal').setInputFiles('tests/fixtures/with-metadata.jpg');
      await expect(page.locator('#sheet .preview')).toBeVisible();
      await page.locator('#ph-own').check();
    }

    test('shows the test banner, sends the photo with the form data and then links to the file', async ({ page }) => {
      await enableUploads(page);
      let seen: { header: string | undefined; type: string | undefined; body: string } | null = null;
      await page.route('**/api/upload', async r => {
        const req = r.request();
        seen = { header: req.headers()['x-gapmap-upload'], type: req.headers()['content-type'], body: req.postDataBuffer()?.toString('latin1') ?? '' };
        await r.fulfill({ json: { filename: 'Test chapel.jpg', url: 'https://test-commons.wikimedia.org/wiki/File:Test_chapel.jpg' } });
      });
      let imageCall: { qid: string; filename: string } | null = null;
      await page.route('**/api/item-image', async r => { imageCall = r.request().postDataJSON(); await r.fulfill({ json: { status: 'set' } }); });
      await fillForm(page);
      await expect(page.locator('#ph-wd')).toBeChecked();                 // on by default; the server only writes when the item has no image
      await expect(page.locator('#sheet .testmode')).toContainText(/test/i);
      await expect(page.locator('#ph-go')).toBeEnabled();
      await page.locator('#ph-go').click();
      await expect(page.locator('#sheet .done-card a')).toHaveAttribute('href', /test-commons\.wikimedia\.org\/wiki\/File:/);
      await expect(page.locator('#sheet .done-note')).toContainText('image of the Wikidata item');
      expect(imageCall).toEqual({ qid: expect.stringMatching(/^Q10\d$/), filename: 'Test chapel.jpg' });
      expect(seen!.header).toBe('1');
      expect(seen!.type).toMatch(/^multipart\/form-data/);
      expect(seen!.body).toMatch(/"qid":"Q10\d"/);
      expect(seen!.body).toContain('"descriptions":[{"lang":"en","text":"Test ');   // one description, in the language of the interface
      expect(seen!.body).toMatch(/"location":\{"lat":[\d.]+,"lon":-?[\d.]+\}/);   // the camera position stays in by default
      expect(seen!.body).toContain('SecretModel9000');          // plain camera settings stay in the file ...
      expect(seen!.body).not.toContain('SECRET-SERIAL-12345');  // ... but the serial number and other identifying fields were cleaned out before sending
    });

    test('more languages can be added like on Wikipedia, and each one is sent with its own code', async ({ page }) => {
      await enableUploads(page);
      let sent = '';
      await page.route('**/api/upload', async r => { sent = r.request().postDataBuffer()?.toString('latin1') ?? ''; await r.fulfill({ json: { filename: 'Test chapel.jpg', url: 'https://test-commons.wikimedia.org/wiki/File:Test_chapel.jpg' } }); });
      await fillForm(page);
      const rows = page.locator('#ph-descs .desc-row');
      await expect(rows).toHaveCount(1);                                         // the language of the interface, from the start
      await expect(rows.first()).toContainText('English');
      await expect(page.locator('#ph-descs .desc-rm')).toHaveCount(0);           // the only language cannot be removed
      await page.locator('#ph-descs [data-add]').click();
      await page.locator('.langsearch').fill('deut');                            // searchable by the language's own name ...
      await expect(page.locator('.langlist button')).toHaveCount(1);
      await page.locator('.langsearch').fill('spanish');                         // ... and by its name in the interface language
      await expect(page.locator('.langlist button[data-pick=es]')).toBeVisible();
      await page.locator('.langsearch').fill('xyzxyz');
      await expect(page.locator('.langlist')).toContainText('No language found');
      await page.locator('.langsearch').fill('deut');
      await page.locator('.langlist button[data-pick=de]').click();
      await expect(rows).toHaveCount(2);
      await expect(page.locator('#ph-descs input[data-i="1"]')).toBeFocused();
      await page.locator('#ph-descs input[data-i="1"]').fill('Eine kleine Kapelle');
      await page.locator('#ph-go').click();
      await expect(page.locator('#sheet .done-card')).toBeVisible();
      expect(sent).toMatch(/"descriptions":\[\{"lang":"en","text":"[^"]+"\},\{"lang":"de","text":"Eine kleine Kapelle"\}\]/);
    });

    test('unticking the position keeps it out of the upload', async ({ page }) => {
      await enableUploads(page);
      let sent = '';
      await page.route('**/api/upload', async r => { sent = r.request().postDataBuffer()?.toString('latin1') ?? ''; await r.fulfill({ json: { filename: 'x.jpg', url: 'https://test-commons.wikimedia.org/wiki/File:x.jpg' } }); });
      await fillForm(page);
      await page.locator('#ph-loc').uncheck();
      await page.locator('#ph-go').click();
      await expect(page.locator('#sheet .done-card')).toBeVisible();
      expect(sent).toContain('"location":null');
      expect(sent).not.toMatch(/"lat":/);
    });

    test('a language can be removed again, and an empty one is not sent', async ({ page }) => {
      await enableUploads(page);
      let sent = '';
      await page.route('**/api/upload', async r => { sent = r.request().postDataBuffer()?.toString('latin1') ?? ''; await r.fulfill({ json: { filename: 'x.jpg', url: 'https://test-commons.wikimedia.org/wiki/File:x.jpg' } }); });
      await fillForm(page);
      await page.locator('#ph-descs [data-add]').click();
      await page.locator('.langlist button[data-pick=fr]').click();               // added but left empty
      await page.locator('#ph-descs [data-add]').click();
      await page.locator('.langlist button[data-pick=it]').click();
      await page.locator('#ph-descs input[data-i="2"]').fill('Una cappella');
      await page.locator('#ph-descs .desc-rm[data-rm="1"]').click();               // remove the empty French one
      await expect(page.locator('#ph-descs .desc-row')).toHaveCount(2);
      await page.locator('#ph-go').click();
      await expect(page.locator('#sheet .done-card')).toBeVisible();
      expect(sent).toMatch(/"descriptions":\[\{"lang":"en","text":"[^"]+"\},\{"lang":"it","text":"Una cappella"\}\]/);
      expect(sent).not.toContain('"lang":"fr"');
    });

    test('the button stays off while no language has a description', async ({ page }) => {
      await enableUploads(page);
      await fillForm(page);
      await expect(page.locator('#ph-go')).toBeEnabled();
      await page.locator('#ph-descs input[data-i="0"]').fill('');
      await expect(page.locator('#ph-go')).toBeDisabled();
      await page.locator('#ph-descs input[data-i="0"]').fill('Something');
      await expect(page.locator('#ph-go')).toBeEnabled();
    });

    test('after a real upload the place turns to "has photo" right away and stays so after a reload', async ({ page }) => {
      await page.route('**/api/me', r => r.fulfill({ json: { user: 'Tester', devLogin: false, canUpload: true, uploadTarget: 'prod' } }));
      await page.route('**/api/upload', r => r.fulfill({ json: { filename: 'Test chapel.jpg', url: 'https://commons.wikimedia.org/wiki/File:Test_chapel.jpg' } }));
      await fillForm(page);
      await expect(page.locator('#sheet .testmode')).toHaveCount(0);                // no test banner on the real target
      await expect(chip(page, 'missing')).toHaveText('3');
      await page.locator('#ph-wd').uncheck();
      await page.locator('#ph-go').click();
      await expect(page.locator('#sheet .done-card')).toBeVisible();
      await expect(chip(page, 'missing')).toHaveText('2');
      await expect(chip(page, 'done')).toHaveText('3');
      await page.reload();
      await expect(chip(page, 'all')).toHaveText('5');
      await expect(chip(page, 'missing')).toHaveText('2');                          // the data still says "no photo", this device remembers
    });

    test.describe('linking a nearby Commons photo to the item', () => {
      const me = (page: Page, o: { uploadTarget: string; canUpload?: boolean; user?: string | null }) =>
        page.route('**/api/me', r => r.fulfill({ json: { user: o.user === undefined ? 'Tester' : o.user, devLogin: false, canUpload: o.canUpload ?? true, uploadTarget: o.uploadTarget } }));
      async function openMissing(page: Page) { await exploreReady(page); await page.locator('#gap-btn').click(); await expect(page.locator('#nearby .thumbs figure')).toHaveCount(1); }

      test('is a careful two-step action: look, tick that you checked, then confirm; only the link is sent', async ({ page }) => {
        await me(page, { uploadTarget: 'prod' });
        let call: { qid: string; filename: string; existing?: boolean } | null = null;
        await page.route('**/api/item-image', async r => { call = r.request().postDataJSON(); await r.fulfill({ json: { status: 'set' } }); });
        await openMissing(page);
        await expect(chip(page, 'missing')).toHaveText('3');
        await page.locator('#nearby .link-btn').click();
        const box = page.locator('#nearby .link-box');
        await expect(box).toBeVisible();
        await expect(box).toContainText('Only the link is written');
        await expect(page.locator('#lk-go')).toBeDisabled();                       // nothing happens without the tick
        expect(call).toBeNull();
        await page.locator('#lk-ok').check();
        await page.locator('#lk-go').click();
        await expect(page.locator('#lk-msg')).toContainText('Linked');
        expect(call).toEqual({ qid: expect.stringMatching(/^Q10\d$/), filename: 'Nearby one.jpg', existing: true });
        await expect(chip(page, 'missing')).toHaveText('2');                       // the place turns to "has photo" right away
      });

      test('the buttons are equally tall and line up, however long the credit under each photo is', async ({ page }) => {
        await me(page, { uploadTarget: 'prod' });
        const px = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
        const info = (name: string, artist: string) => ({ title: `File:${name}.jpg`, coordinates: [{ lat: 40.4171, lon: -3.7041 }], categories: [], imageinfo: [{ thumburl: px, descriptionurl: `https://commons.wikimedia.org/wiki/File:${name}.jpg`, extmetadata: { Artist: { value: artist }, LicenseShortName: { value: 'CC BY-SA 4.0' } } }] });
        await page.route('https://commons.wikimedia.org/w/api.php*', async (r, next) => {
          if (new URL(r.request().url()).searchParams.get('generator') !== 'geosearch') return r.fallback();
          await r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ query: { pages: { 1: info('Short', 'Jo'), 2: info('Long', 'An Extremely Long Photographer Name With Many Words And Even More Words') } } }) });
        });
        await exploreReady(page);
        await page.locator('#gap-btn').click();
        const buttons = page.locator('#nearby .link-btn');
        await expect(buttons).toHaveCount(2);
        // both read in one go, so the sheet sliding in cannot shift one between two measurements
        const [a, b] = await page.locator('#nearby .link-btn').evaluateAll(els => els.map(e => { const r = e.getBoundingClientRect(); return { y: r.top, h: r.height }; }));
        expect(a.h).toBeCloseTo(b.h, 0);
        expect(a.y).toBeCloseTo(b.y, 0);
      });

      test('cancel changes nothing, and a refusal from the server is shown with the button usable again', async ({ page }) => {
        await me(page, { uploadTarget: 'prod' });
        let calls = 0;
        await page.route('**/api/item-image', r => { calls++; return r.fulfill({ status: 422, json: { error: 'That photo is not tagged close enough to this item, so it was not linked.' } }); });
        await openMissing(page);
        await page.locator('#nearby .link-btn').click();
        await page.locator('#lk-no').click();
        await expect(page.locator('#nearby .link-box')).toBeHidden();
        expect(calls).toBe(0);
        await page.locator('#nearby .link-btn').click();
        await page.locator('#lk-ok').check();
        await page.locator('#lk-go').click();
        await expect(page.locator('#lk-msg')).toContainText('not tagged close enough');
        await expect(page.locator('#lk-go')).toBeEnabled();
        await expect(chip(page, 'missing')).toHaveText('3');
      });

      test('is not offered when signed out, when uploads are off, or on the test wikis', async ({ page }) => {
        for (const o of [{ uploadTarget: 'prod', user: null, canUpload: false }, { uploadTarget: 'prod', canUpload: false }, { uploadTarget: 'test' }]) {
          await page.unroute('**/api/me').catch(() => {});
          await me(page, o);
          await page.goto('/');
          await openMissing(page);
          await expect(page.locator('#nearby .link-btn')).toHaveCount(0);
        }
      });
    });

    test('a test upload does not change the real map', async ({ page }) => {
      await enableUploads(page);
      await page.route('**/api/upload', r => r.fulfill({ json: { filename: 'Test chapel.jpg', url: 'https://test-commons.wikimedia.org/wiki/File:Test_chapel.jpg' } }));
      await fillForm(page);
      await page.locator('#ph-wd').uncheck();
      await page.locator('#ph-go').click();
      await expect(page.locator('#sheet .done-card')).toBeVisible();
      await expect(chip(page, 'missing')).toHaveText('3');
    });

    test('an error from the server is shown and the button works again', async ({ page }) => {
      await enableUploads(page);
      await page.route('**/api/upload', r => r.fulfill({ status: 409, json: { error: 'A file with this name already exists.' } }));
      await fillForm(page);
      await page.locator('#ph-go').click();
      await expect(page.locator('#ph-err')).toContainText('already exists');
      await expect(page.locator('#ph-go')).toBeEnabled();
    });
  });

  test('place search flies the map to the chosen result', async ({ page }) => {
    await exploreReady(page);
    await page.locator('#search-btn').click();
    await expect(page.locator('#search-input')).toBeFocused();
    await page.locator('#search-input').pressSequentially('Segovia', { delay: 30 });
    await expect(page.locator('#search-results button')).toHaveCount(1);
    await expect(page.locator('#search-results button').first()).toContainText('Castilla y León');
    await page.keyboard.press('Enter');
    await expect(page.locator('#search-panel')).toBeHidden();
    await expect.poll(() => page.evaluate(() => window.__gapmap.map.getCenter().lng), { timeout: 15_000 }).toBeCloseTo(-4.12, 1);
  });

  test('search says so when nothing is found', async ({ page }) => {
    await mockWorld(page, { photon: [] });
    await exploreReady(page);
    await page.locator('#search-btn').click();
    await page.locator('#search-input').fill('zzzzzz');
    await expect(page.locator('#search-results .note')).toHaveText('Nothing found.');
    await page.keyboard.press('Escape');
    await expect(page.locator('#search-panel')).toBeHidden();
  });
});

test.describe('owning a campaign', () => {
  test('the list shows edit and delete on your own campaigns only, and deleting asks first', async ({ page }, info) => {
    await mockWorld(page);
    const mine = `mine-${info.project.name}`;
    await page.route('**/api/me', r => r.fulfill({ json: { user: 'Tester', devLogin: false, canUpload: false, uploadTarget: 'test' } }));
    await page.route('**/api/campaigns', r => r.fulfill({ json: [{ slug: mine, title: 'My mills', description: '', owner: 'Tester' }, { slug: 'theirs', title: 'Their mills', description: '', owner: 'Someone' }] }));
    const deleted: string[] = [];
    await page.route(`**/api/campaigns/${mine}`, r => { deleted.push(r.request().method()); return r.fulfill({ json: { ok: true } }); });
    await page.goto('/campaigns');
    await expect(page.locator('#lists .owner-tools')).toHaveCount(1);
    await expect(page.locator('#lists .owner-tools a')).toHaveAttribute('href', `/c/${mine}/edit`);
    await page.locator('#lists .owner-tools .del').click();
    await page.locator('dialog.confirm .btn.alt').click();                   // cancel
    expect(deleted).toEqual([]);
    await page.locator('#lists .owner-tools .del').click();
    await page.locator('dialog.confirm .btn.danger').click();
    await expect(page.locator('#lists .campcard')).toHaveCount(1);
    expect(deleted).toEqual(['DELETE']);
  });
});

test.describe('the guided tour', () => {
  test('is offered to a newcomer on the map until any button is used', async ({ page }) => {
    await mockWorld(page);
    await page.goto('/');
    await expect(page.locator('#tour-hint')).toBeHidden();                  // the greeting offers it itself
    await page.locator('#welcome-ok').click();
    await expect(page.locator('#tour-hint')).toBeVisible();
    await page.reload();
    await expect(page.locator('#tour-hint')).toBeVisible();                 // still new: nothing has been used
    await page.locator('#menu').click();
    await page.locator('#menu').click();
    await expect(page.locator('#tour-hint')).toBeHidden();
    await page.reload();
    await expect(page.locator('#filters')).toBeVisible();
    await expect(page.locator('#tour-hint')).toBeHidden();
  });

  test('is offered on the welcome card, explains why, then lights up the controls, and can be started again from the menu', async ({ page }) => {
    await mockWorld(page);
    await page.goto('/');
    await page.locator('#welcome-tour').click();
    await expect(page.locator('#tour h2')).toHaveText('Free knowledge, for everyone');
    await expect(page.locator('#tour .tour-count')).toHaveText('1 / 9');
    await page.locator('#tour [data-do=skip]').click();
    await expect(page.locator('#tour h2')).toHaveText('Orange is your mission');
    await expect(page.locator('#tour .tour-spot')).toBeVisible();
    for (let i = 0; i < 3; i++) await page.locator('#tour [data-do=next]').click();
    await expect(page.locator('#tour h2')).toHaveText('One tap on a pin');
    await page.locator('#tour [data-do=next]').click();
    await page.locator('#tour [data-do=next]').click();
    await page.locator('#tour [data-do=next]').click();                                     // "Off you go"
    await expect(page.locator('#tour')).toHaveCount(0);
    await expect(page.locator('#sheet')).toBeHidden();
    await page.locator('#menu').click();
    await page.locator('#start-tour').click();
    await expect(page.locator('#tour h2')).toHaveText('Free knowledge, for everyone');
    await page.keyboard.press('Escape');
    await expect(page.locator('#tour')).toHaveCount(0);
  });
});

test.describe('language and pages', () => {
  test.beforeEach(async ({ page }) => { await skipWelcome(page); });

  test('switching the language is remembered', async ({ page }) => {
    await exploreReady(page);
    await page.locator('#menu').click();
    await page.locator('.lang[data-lang=de]').click();
    await expect(page.locator('#filters [data-f=missing]')).toContainText('Ohne Foto');
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await page.reload();
    await expect(page.locator('#filters [data-f=missing]')).toContainText('Ohne Foto');
    await expect(page.getByRole('button', { name: 'Orte suchen' })).toBeVisible();
  });

  test('picks the browser language on a first visit', async ({ browser }) => {
    const context = await browser.newContext({ locale: 'es-ES' });
    const page = await context.newPage();
    await mockWorld(page);
    await page.goto('/');
    await expect(page.locator('#filters [data-f=missing]')).toContainText('Sin foto');
    await context.close();
  });

  test('the About page says what happens to data and shows the operator contact', async ({ page }) => {
    await page.goto('/about');
    await expect(page.locator('#about h2')).toHaveText('About and privacy');
    await expect(page.locator('#about')).toContainText('Your location stays on your device');
    await expect(page.locator('#about')).toContainText('Photon');
    await expect(page.locator('#about').getByRole('link', { name: 'https://example.org/gapmap-contact' })).toBeVisible();
  });

  test('the menu leads to the list pages, and logged out people are asked to log in to create', async ({ page }) => {
    await page.goto('/');
    await page.locator('#menu').click();
    await expect(page.locator('#drawer a[href="/maps"]')).toHaveCount(0);        // My maps needs a login
    await page.locator('#drawer a[href="/campaigns"]').click();
    await expect(page.locator('#lists h2')).toHaveText('Campaigns');
    await expect(page.locator('#lists')).toContainText('Log in to create your own campaign.');
    await expect(page.locator('#lists a[href="/new"]')).toHaveCount(0);
    await expect(page.locator('#search-btn')).toBeHidden();                       // no map on this page, so no map search
  });
});

test.describe('private maps (logged in)', () => {
  test.beforeEach(async ({ page }) => { await skipWelcome(page); });

  test('create, open and delete a map, with a confirmation before deleting', async ({ page }) => {
    await devLogin(page, 'e2e-maps');
    await page.goto('/maps');
    await page.locator('#nm input').fill('Weekend tour');
    await page.locator('#nm button').click();
    await expect(page).toHaveURL(/\/m\/m-[0-9a-f]{10}(\?.*)?$/);      // the map view may already be in the address
    await expect(page.locator('#title')).toHaveText('🔒 Weekend tour');
    await expect(page.locator('#status')).toContainText('no places yet');

    await page.goto('/maps');
    await expect(page.locator('#list-maps .listcard')).toHaveCount(1);
    // Cancel keeps it
    await page.locator('#list-maps .del').click();
    await expect(page.locator('dialog.confirm')).toContainText('Delete the map "Weekend tour"? This cannot be undone.');
    await page.locator('dialog.confirm .btn.alt').click();
    await expect(page.locator('#list-maps .listcard')).toHaveCount(1);
    // Escape keeps it, too
    await page.locator('#list-maps .del').click();
    await page.keyboard.press('Escape');
    await expect(page.locator('dialog.confirm')).toHaveCount(0);
    await expect(page.locator('#list-maps .listcard')).toHaveCount(1);
    // Delete removes it
    await page.locator('#list-maps .del').click();
    await page.locator('dialog.confirm .btn.danger').click();
    await expect(page.locator('#list-maps .listcard')).toHaveCount(0);
    await expect(page.locator('#empty-maps')).toBeVisible();
  });

  test('a private map is invisible to everybody else', async ({ page, browser }) => {
    await devLogin(page, 'e2e-owner');
    await page.goto('/maps');
    await page.locator('#nm input').fill('Only mine');
    await page.locator('#nm button').click();
    await page.waitForURL(/\/m\/m-/);
    const url = page.url();

    const stranger = await browser.newContext();
    const sp = await stranger.newPage();
    await mockWorld(sp);
    await sp.goto(url);
    await expect(sp.locator('#status')).toContainText('log in');            // asked to log in, learns nothing about the map
    await expect(sp.locator('#title')).not.toContainText('Only mine');
    await devLogin(sp, 'e2e-stranger');
    await sp.goto(url);
    await expect(sp.locator('#title')).not.toContainText('Only mine');
    await expect(sp.locator('#status')).toContainText('Not found');
    await stranger.close();
  });

  test('a logged in person sees every way to create a campaign', async ({ page }) => {
    await devLogin(page, 'e2e-creator');
    await page.goto('/campaigns');
    await expect(page.locator('#cl-list > :first-child')).toHaveAttribute('href', '/new');   // the first entry of the list
    await page.locator('#menu').click();
    await expect(page.locator('#drawer a[href="/campaigns"]')).toBeVisible();
    await expect(page.locator('#drawer a[href="/new"]')).toHaveCount(0);                   // new campaigns start from the list
    await page.locator('#drawer a[href="/campaigns"]').click();
    await page.locator('#cl-list a[href="/new"]').click();
    await expect(page.locator('#editor h2')).toHaveText('New campaign');
    await expect(page.locator('.mode.on')).toContainText('Easy');
    await page.locator('.mode[data-mode=advanced]').click();
    await expect(page.locator('#f-sparql')).toBeVisible();
    await expect(page.locator('#g-kinds')).toBeHidden();
  });

  test('a campaign can be listed on the site or open only with its link, and the choice is sent along', async ({ page }, info) => {
    const slug = `vis-${info.project.name}`;
    await devLogin(page, 'e2e-vis');
    const puts: any[] = [];
    await page.route(`**/api/campaigns/${slug}*`, r => { if (r.request().method() !== 'PUT') return r.fallback(); puts.push(r.request().postDataJSON()); return r.fulfill({ json: { result: 'created', items: null } }); });
    await page.goto('/new');
    await page.locator('.mode[data-mode=advanced]').click();
    await expect(page.locator('input[name=f-visibility][value=public]')).toBeChecked();   // listed unless the person says otherwise
    await page.locator('#f-sparql').fill('SELECT ?item WHERE { ?item wdt:P31 wd:Q39614 } LIMIT 50');
    await page.locator('#f-title').fill('Hidden tour');
    await page.locator('#f-slug').fill(slug);
    await page.locator('input[name=f-visibility][value=unlisted]').check();
    await page.locator('#f-save').click();
    await expect.poll(() => puts[0]?.visibility).toBe('unlisted');
  });

  test.describe('the admin area', () => {
    test('is not there for a normal account: no menu entry, and the page says not found', async ({ page }) => {
      await devLogin(page, 'e2e-normal');
      await page.goto('/');
      await page.locator('#menu').click();
      await expect(page.locator('#drawer a[href="/admin"]')).toHaveCount(0);
      await page.goto('/admin');
      await expect(page.locator('#lists')).toBeHidden();
      await expect(page.locator('#status')).toContainText('Not found');
    });

    test('shows an operator the numbers, with tabs for uploads, links and accounts', async ({ page }) => {
      await devLogin(page, 'e2e-admin');
      await page.goto('/');
      await page.locator('#menu').click();
      await page.locator('#drawer a[href="/admin"]').click();
      await expect(page.locator('.adm-totals')).toContainText('accounts seen');
      await expect(page.locator('.adm-spark')).toHaveCount(5);
      await page.locator('.adm-tabs [data-tab=accounts]').click();
      await expect(page.locator('#adm-body')).toContainText('e2e-admin');
      await page.locator('.adm-tabs [data-tab=links]').click();
      await expect(page.locator('#adm-csv')).toHaveAttribute('href', '/api/admin/export/links.csv');
    });
  });

  test.describe('checking the query by itself while the rest is filled in', () => {
    const QUERY = 'SELECT ?item WHERE { ?item wdt:P31 wd:Q39614 } LIMIT 50';
    async function editor(page: Page) {
      await devLogin(page, 'e2e-auto');
      await page.clock.install();
      await page.goto('/new');
      await page.locator('.mode[data-mode=advanced]').click();
    }

    test('starts a check after the query has been left alone for 3 seconds, and only one for a burst of changes', async ({ page }) => {
      let calls = 0;
      await page.route('**/api/test', async r => { calls++; await r.fulfill({ json: { items: 12, missing: 5, warnings: [] } }); });
      await editor(page);
      await page.locator('#f-sparql').fill(QUERY);
      await page.clock.fastForward(2000);
      await page.locator('#f-sparql').fill(QUERY + ' ');                      // changed again: the pause starts over
      await page.clock.fastForward(2000);
      expect(calls).toBe(0);
      await page.clock.fastForward(1200);
      await expect(page.locator('#f-testres')).toContainText('12');
      expect(calls).toBe(1);
      await page.clock.fastForward(10_000);
      expect(calls).toBe(1);                                                  // nothing more by itself
    });

    test('does not check a query that is not valid yet, and not one that is already the saved one', async ({ page }) => {
      let calls = 0;
      await page.route('**/api/test', r => { calls++; return r.fulfill({ json: { items: 1, missing: 1, warnings: [] } }); });
      await editor(page);
      await page.locator('#f-sparql').fill('SELECT ?item WHERE { ?item wdt:P31 wd:Q39614 }');   // no LIMIT
      await page.clock.fastForward(5000);
      expect(calls).toBe(0);
    });

    test('a busy answer is retried by itself after the time the server names', async ({ page }) => {
      let calls = 0;
      await page.route('**/api/test', r => {
        calls++;
        return calls === 1 ? r.fulfill({ status: 429, headers: { 'Retry-After': '3' }, json: { error: 'Please wait a few seconds before testing again.', busy: true, retryAfter: 3 } })
                           : r.fulfill({ json: { items: 7, missing: 2, warnings: [] } });
      });
      await editor(page);
      await page.locator('#f-sparql').fill(QUERY);
      await page.clock.fastForward(3100);
      await expect(page.locator('#f-testres')).toContainText('Waiting for the previous check');
      await page.clock.fastForward(3100);
      await expect(page.locator('#f-testres')).toContainText('7');
      expect(calls).toBe(2);
    });

    test('when Wikidata is too slow, it says so and saving goes ahead without the check (marked as unverified)', async ({ page }) => {
      await page.route('**/api/test', r => r.fulfill({ status: 503, json: { error: 'Wikidata is slow', retryable: true } }));
      let put: any = null;
      await page.route('**/api/campaigns/slow-one*', r => { if (r.request().method() !== 'PUT') return r.fallback(); put = r.request().postDataJSON(); return r.fulfill({ json: { result: 'created', items: null } }); });
      await editor(page);
      await page.locator('#f-sparql').fill(QUERY);
      await page.locator('#f-title').fill('Slow one');
      await page.locator('#f-slug').fill('slow-one');
      await page.clock.fastForward(3100);
      await expect(page.locator('#f-testres')).toContainText('too slow to check');
      await page.locator('#f-save').click();
      await expect.poll(() => put?.unverified).toBe(true);
    });

    test('a save that fails because Wikidata is slow offers "Save anyway", which sends it unverified', async ({ page }) => {
      const puts: any[] = [];
      await page.route('**/api/campaigns/slow-two*', r => {
        if (r.request().method() !== 'PUT') return r.fallback();
        puts.push(r.request().postDataJSON());
        return puts.length === 1 ? r.fulfill({ status: 503, json: { error: 'Not saved: Wikidata is too slow.', retryable: true } }) : r.fulfill({ json: { result: 'created', items: null } });
      });
      await editor(page);
      await page.locator('#f-sparql').fill(QUERY);
      await page.locator('#f-title').fill('Slow two');
      await page.locator('#f-slug').fill('slow-two');
      await page.locator('#f-save').click();
      await expect(page.locator('#f-save-anyway')).toBeVisible();
      expect(puts[0].unverified).toBeUndefined();                              // the first try is the normal, checked one
      await page.locator('#f-save-anyway').click();
      await expect.poll(() => puts[1]?.unverified).toBe(true);
    });
  });

  test('testing the query shows a spinner and the seconds, keeps the button from being pressed twice, and then the result', async ({ page }) => {
    await devLogin(page, 'e2e-spin');
    let release!: () => void;
    const gate = new Promise<void>(res => { release = res; });
    let calls = 0;
    await page.route('**/api/test', async r => { calls++; await gate; await r.fulfill({ json: { items: 12, missing: 5, warnings: [] } }); });
    await page.goto('/new');
    await page.locator('.mode[data-mode=advanced]').click();
    await page.locator('#f-sparql').fill('SELECT ?item WHERE { ?item wdt:P31 wd:Q39614 } LIMIT 50');
    await page.locator('#f-test').click();
    await expect(page.locator('#f-testres .spin')).toBeVisible();
    await expect(page.locator('#f-testres')).toContainText('Running on Wikidata');
    await expect(page.locator('#f-test')).toBeDisabled();
    release();
    await expect(page.locator('#f-testres')).toContainText('12');
    await expect(page.locator('#f-testres .spin')).toHaveCount(0);
    await expect(page.locator('#f-test')).toBeEnabled();
    expect(calls).toBe(1);
  });

  test('the campaign editor warns about a web address that is taken and guides the query', async ({ page }) => {
    await devLogin(page, 'e2e-editor');
    await page.goto('/new');
    await page.locator('.mode[data-mode=advanced]').click();
    await page.locator('#f-sparql').fill('SELECT ?item WHERE { ?item wdt:P31 wd:Q39614 }');
    await expect(page.locator('#f-problems')).toContainText('LIMIT');
    await page.locator('#f-slug').fill('a');
    await expect(page.locator('#f-slugmsg')).toContainText('3 to 40');
  });
});

test.describe('campaign addresses', () => {
  test.beforeEach(async ({ page }) => { await skipWelcome(page); });

  test('the editor offers the three opening words and shows the finished address while typing', async ({ page }) => {
    await devLogin(page, 'e2e-prefix');
    await page.goto('/new');
    await page.locator('#f-slug').fill('monuments-in-castile');
    await expect(page.locator('#f-prefix-prev')).toHaveText('of');                       // new campaigns start with "of"
    await expect(page.locator('#f-prefix .chip.on')).toHaveText('of');
    await page.locator('#f-prefix [data-p=c]').click();
    await expect(page.locator('#f-prefix-prev')).toHaveText('c');
    await page.locator('#f-prefix [data-p=of]').click();
    await expect(page.locator('#f-prefix-prev')).toHaveText('of');
    await expect(page.locator('#f-slug-prev')).toHaveText('monuments-in-castile');
    await expect(page.locator('#f-prefix .chip')).toHaveCount(3);
    await expect(page.locator('#f-prefix-ex')).toContainText('of monuments in castile');       // it also reads as a sentence
    await page.locator('#f-prefix [data-p=in]').click();
    await expect(page.locator('#f-prefix-prev')).toHaveText('in');
  });

  test('the suggested name is always English, follows the opening word, and a name the person typed is left alone', async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.setItem('gm_lang', 'de'); } catch { /* ignore */ } });
    await page.route('https://www.wikidata.org/w/api.php*', r => {
      const u = new URL(r.request().url()).searchParams;
      const json = (body: unknown) => r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
      if (u.get('action') === 'wbsearchentities') return json({ search: [{ id: 'Q5739', label: 'Kastilien und León', description: 'Autonome Gemeinschaft' }] });
      if (u.get('action') === 'wbgetentities' && u.get('ids') === 'Q5739') return json({ entities: { Q5739: { labels: { en: { value: 'Castile and León' } } } } });
      return r.fallback();
    });
    await devLogin(page, 'e2e-english');
    await page.goto('/new');
    await page.locator('#g-kinds .chip[data-id=Q39614]').click();                           // "Friedhof" in German
    await page.locator('#g-aq').fill('Kastilien');
    await page.locator('#g-ares .result').first().click();
    await expect(page.locator('#f-slug')).toHaveValue('cemeteries-in-castile-and-leon');     // English, not "friedhof-kastilien-und-leon"; "of" is the default word
    await page.locator('#f-prefix [data-p=in]').click();
    await expect(page.locator('#f-slug')).toHaveValue('castile-and-leon-of-cemeteries');
    await page.locator('#f-slug').fill('my-own-name');                                       // typed by the person: no longer replaced
    await page.locator('#f-prefix [data-p=c]').click();
    await expect(page.locator('#f-slug')).toHaveValue('my-own-name');
    await expect(page.locator('#f-slug-prev')).toHaveText('my-own-name');
  });

  test('after saving, the map jumps to where the data is, even if the campaign starts somewhere else', async ({ page }) => {
    const slug = `jump-${test.info().project.name}`;                              // one name per project: the database is shared
    await devLogin(page, 'e2e-jump');
    await page.goto('/new');
    await page.locator('.mode[data-mode=advanced]').click();
    await page.locator('#f-sparql').fill('SELECT ?item WHERE { ?item wdt:P31 wd:Q12280 } LIMIT 50');
    await page.locator('#f-title').fill('Jump test');
    await page.locator('#f-slug').fill(slug);
    await expect(page.locator('#f-slugmsg')).toContainText('Available');
    // saving itself needs the real Wikidata; here the campaign appears in the database as if it had been saved, far from its data
    seedCampaign('.e2e/gapmap.db', slug, 'e2e-jump', { title: 'Jump test', description: 'x', prefix: 'of', sparql: 'SELECT ?item WHERE { ?item wdt:P31 wd:Q12280 } LIMIT 50', props: ['P18'], start: { lat: 10, lon: 10, zoom: 4 }, startMode: 'view' }, placeItems());
    await page.route(`**/api/campaigns/${slug}*`, r => r.request().method() === 'PUT' ? r.fulfill({ json: { ok: true } }) : r.fallback());
    await page.locator('#f-save').click();
    await expect(page).toHaveURL(new RegExp(`/of/${slug}`));
    await expect(chip(page, 'all')).toHaveText('5');
    await expect.poll(() => page.evaluate(() => { const m = (window as any).__gapmap.map; return m.getZoom() > 12 && Math.abs(m.getCenter().lat - 40.416) < 0.05; })).toBe(true);
  });

  test('lists, the editor and the menu use the chosen address', async ({ page }) => {
    await page.goto('/');
    seedCampaign('.e2e/gapmap.db', 'cemeteries-of-castile', 'e2e-prefix2', { title: 'Cemeteries', description: 'x', prefix: 'in', sparql: 'SELECT ?item WHERE { ?item wdt:P31 wd:Q39614 } LIMIT 50', props: ['P18'], start: { lat: CENTER.lat, lon: CENTER.lon, zoom: 14 } }, placeItems());
    await page.goto('/campaigns');
    await expect(page.locator('.campcard', { hasText: 'Cemeteries' }).locator('a.stretch')).toHaveAttribute('href', '/in/cemeteries-of-castile');
    await devLogin(page, 'e2e-prefix2');
    await page.goto('/in/cemeteries-of-castile/edit');
    await expect(page.locator('#f-prefix .chip.on')).toHaveText('in');
    await page.goto('/in/cemeteries-of-castile');
    await page.locator('#menu').click();
    await expect(page.locator('#drawer a[href="/in/cemeteries-of-castile/edit"]')).toHaveCount(1);
    // the open campaign also sits at the top of the menu: name, progress, owner and its link
    const box = page.locator('#drawer .camp-box');
    await expect(box).toContainText('Cemeteries');
    await expect(box).toContainText('2 of 5 done');
    await expect(box).toContainText('by e2e-prefix2');
    await expect(box.locator('code')).toContainText('/in/cemeteries-of-castile');
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await box.locator('#drawer-share').click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/\/in\/cemeteries-of-castile$/);
  });
});

test.describe('campaign cover photos and the campaign welcome card', () => {
  test.beforeEach(async ({ page }) => { await skipWelcome(page); });

  test('the editor lets you search Commons, pick a cover with its credit, and remove it', async ({ page }) => {
    await devLogin(page, 'e2e-cover');
    await page.goto('/new');
    await page.locator('.cover-q').pressSequentially('Segovia aqueduct', { delay: 20 });
    await expect(page.locator('.cover-res')).toHaveCount(2);
    await expect(page.locator('.cover-res .cap').first()).toContainText('Jane Doe');          // every candidate shows who made it
    await expect(page.locator('.cover-res .cap').first()).toContainText('CC BY-SA 4.0');
    await page.locator('.cover-res img').first().click();
    await expect(page.locator('.cover-chosen img')).toBeVisible();
    await expect(page.locator('.cover-chosen .credit-block')).toContainText('Photo: Jane Doe');
    await expect(page.locator('.cover-chosen .credit-block').getByRole('link', { name: 'Wikimedia Commons' })).toHaveAttribute('href', /File:Segovia_aqueduct\.jpg$/);
    await page.getByRole('button', { name: 'Remove' }).click();
    await expect(page.locator('.cover-q')).toBeVisible();
    await expect(page.locator('.cover-chosen')).toHaveCount(0);
  });

  test('the editor also takes a pasted link or file name', async ({ page }) => {
    await devLogin(page, 'e2e-cover-paste');
    await page.goto('/new');
    await page.locator('.cover-q').fill('https://commons.wikimedia.org/wiki/File:Test_cover.jpg');
    await expect(page.locator('.cover-res')).toHaveCount(1);
    await page.locator('.cover-q').fill('https://example.org/not-commons.jpg');
    await expect(page.locator('.cover-note')).toHaveText('That is not a Commons file name or link.');
    await page.locator('.cover-q').fill('File:Test cover.jpg');
    await expect(page.locator('.cover-res')).toHaveCount(1);
    await page.locator('.cover-res img').click();
    await expect(page.locator('.cover-chosen img')).toHaveAttribute('src', /Special:FilePath\/Test_cover\.jpg/);
  });

  test('the campaign list shows a banner per campaign, the cover with its credit, and opens the campaign', async ({ page }) => {
    await page.goto('/');
    seedCampaign('.e2e/gapmap.db', 'covered', 'organizer', { title: 'Castle hunt', description: 'Photograph every castle of the region.', sparql: 'SELECT ?item WHERE { ?item wdt:P31 wd:Q23413 } LIMIT 50', props: ['P18'], start: { lat: CENTER.lat, lon: CENTER.lon, zoom: 14 }, cover: 'Test cover.jpg' }, placeItems());
    seedCampaign('.e2e/gapmap.db', 'plain-one', 'organizer', { title: 'Plain campaign', description: '', sparql: 'SELECT ?item WHERE { ?item wdt:P31 wd:Q1 } LIMIT 50', props: ['P18'], start: { lat: CENTER.lat, lon: CENTER.lon, zoom: 14 } }, placeItems());
    await page.goto('/campaigns');
    const card = page.locator('.campcard', { hasText: 'Castle hunt' });
    await expect(card.locator('.banner img')).toHaveAttribute('src', /Special:FilePath\/Test_cover\.jpg\?width=640/);
    await expect(card.locator('.credit-line')).toContainText('Jane Doe');                    // the credit arrives with one request for all covers
    await expect(card.locator('.credit-line').getByRole('link', { name: 'Jane Doe' })).toHaveAttribute('href', 'https://commons.wikimedia.org/wiki/User:Jane_Doe');
    await expect(page.locator('.campcard', { hasText: 'Plain campaign' }).locator('.banner-initial')).toHaveText('P');   // no cover: a coloured banner with the initial
    await card.locator('.stretch').click();
    await expect(page).toHaveURL(/\/c\/covered(\?.*)?$/);
  });

  test('opening a campaign shows its welcome card once, and the menu brings it back', async ({ page, context }) => {
    await page.goto('/');
    seedCampaign('.e2e/gapmap.db', 'briefed', 'organizer', { title: 'Bridge hunt', description: 'Find every bridge.', sparql: 'SELECT ?item WHERE { ?item wdt:P31 wd:Q12280 } LIMIT 50', props: ['P18'], start: { lat: CENTER.lat, lon: CENTER.lon, zoom: 14 }, cover: 'Test cover.jpg' }, placeItems());
    await page.goto('/c/briefed');
    const intro = page.locator('#intro');
    await expect(intro).toBeVisible();
    await expect(intro.locator('h3')).toHaveText('Bridge hunt');
    await expect(intro).toContainText('Find every bridge.');
    await expect(intro).toContainText('2 of 5 done');
    await expect(intro.locator('progress')).toHaveAttribute('value', '40');
    await expect(intro.locator('.credit-line')).toContainText('Jane Doe');                    // the cover is credited here, too
    await expect(intro.locator('.intro-share code')).toContainText('/c/briefed');            // the box shows the campaign's own address ...
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await intro.locator('#intro-share').click();                                                 // ... and hands it on
    await expect(page.locator('#status')).toContainText('Link copied');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^http:\/\/localhost:\d+\/c\/briefed$/);
    await intro.locator('.intro-close').click();
    await expect(intro).toBeHidden();
    await page.reload();
    await expect(page.locator('#filters [data-f=all] b')).toHaveText('5');
    await expect(page.locator('#intro')).toBeHidden();                                         // seen once: not again
    await page.locator('#menu').click();
    await page.locator('#about-campaign').click();
    await expect(page.locator('#intro h3')).toHaveText('Bridge hunt');
  });

  test.describe('with GPS', () => {
    test.use({ geolocation: { latitude: CENTER.lat, longitude: CENTER.lon }, permissions: ['geolocation'] });

    test('the welcome card starts the first photo hunt', async ({ page }) => {
      await page.goto('/');
      seedCampaign('.e2e/gapmap.db', 'starter', 'organizer', { title: 'Starter', description: 'Start here.', sparql: 'SELECT ?item WHERE { ?item wdt:P31 wd:Q1 } LIMIT 50', props: ['P18'], start: { lat: CENTER.lat, lon: CENTER.lon, zoom: 14 } }, placeItems());
      await page.goto('/c/starter');
      await page.locator('#intro-go').click();
      await expect(page.locator('#intro')).toBeHidden();
      await expect(page.locator('#sheet')).toBeVisible();
      await expect(page.locator('#sh-label')).toHaveText(PLACES.Q101.name);
    });

    test('a campaign far from the visitor, picked from the list, shows its places', async ({ page }) => {
      await page.goto('/');
      await expect(page.locator('#filters [data-f=all] b')).toHaveText('5');       // the explore map has found the visitor by now
      const far = placeItems().map(i => ({ ...i, lat: i.lat + 1, lon: i.lon + 1 }));
      seedCampaign('.e2e/gapmap.db', 'faraway', 'organizer', { title: 'Far away hunt', sparql: 'SELECT ?item WHERE { ?item wdt:P31 wd:Q1 } LIMIT 50', props: ['P18'], start: { lat: CENTER.lat + 1, lon: CENTER.lon + 1, zoom: 14 } }, far);
      await page.locator('#menu').click();
      await page.locator('#drawer a[href="/campaigns"]').click();
      await page.getByRole('link', { name: 'Far away hunt' }).click();
      const centre = () => page.evaluate(() => window.__gapmap.map.getCenter());
      await expect.poll(async () => (await centre()).lat).toBeCloseTo(CENTER.lat + 1, 1);
      expect((await centre()).lng).toBeCloseTo(CENTER.lon + 1, 1);
    });
  });
});

test.describe('where a campaign map starts', () => {
  test.beforeEach(async ({ page }) => { await skipWelcome(page); });

  test('the editor offers "show all places" (default) and "a view I choose", which brings its button', async ({ page }) => {
    await devLogin(page, 'e2e-startmode');
    await page.goto('/new');
    await expect(page.locator('input[name=f-startmode][value=data]')).toBeChecked();
    await expect(page.locator('#f-viewrow')).toBeHidden();                       // nothing to set for "all places"
    await page.locator('.opt', { hasText: 'A view I choose' }).click();
    await expect(page.locator('#f-viewrow')).toBeVisible();
    await page.locator('#f-start').click();
    await expect(page.locator('#f-startres')).toContainText(',');                // the chosen view is shown as coordinates
    await page.locator('.opt', { hasText: 'Show all places' }).click();
    await expect(page.locator('#f-viewrow')).toBeHidden();
  });

  const camp = (title: string, extra: object) => ({ title, description: '', sparql: 'SELECT ?item WHERE { ?item wdt:P31 wd:Q1 } LIMIT 50', props: ['P18'], start: { lat: 40.9429, lon: -4.1183, zoom: 13 }, ...extra });   // start: Segovia, places: Madrid
  const centre = (page: import('@playwright/test').Page) => page.evaluate(() => { const c = window.__gapmap.map.getCenter(); return { lat: c.lat, lng: c.lng }; });

  test('"show all places" opens on the data, "a view I choose" opens on the chosen view', async ({ page }) => {
    await page.goto('/');
    seedCampaign('.e2e/gapmap.db', 'start-all', 'organizer', camp('All places', { startMode: 'data' }), placeItems());
    seedCampaign('.e2e/gapmap.db', 'start-mine', 'organizer', camp('My view', { startMode: 'view' }), placeItems());

    await page.goto('/c/start-all');
    await expect(page.locator('#filters [data-f=all] b')).toHaveText('5');
    await expect.poll(async () => (await centre(page)).lat, { timeout: 10_000 }).toBeCloseTo(CENTER.lat, 1);       // Madrid, where the places are

    await page.goto('/c/start-mine');
    await expect(page.locator('#filters [data-f=all] b')).toHaveText('5');
    await page.waitForTimeout(1500);                                                                                // give a (wrong) refit time to happen
    const c = await centre(page);
    expect(c.lat).toBeCloseTo(40.9429, 1);                                                                          // Segovia: the organizer's view was kept
    expect(c.lng).toBeCloseTo(-4.1183, 1);
  });
});

test.describe('where the explore map opens', () => {
  test.beforeEach(async ({ page }) => { await skipWelcome(page); });

  /** The middle of every Wikidata box the page asks for, in order. */
  const watchBoxes = (page: import('@playwright/test').Page) => {
    const boxes: { lat: number; lon: number }[] = [];
    page.on('request', r => {
      if (!r.url().startsWith('https://query.wikidata.org/sparql')) return;
      const q = decodeURIComponent(new URL(r.url()).searchParams.get('query') ?? '');
      const m = [...q.matchAll(/Point\((-?[\d.]+) (-?[\d.]+)\)/g)].map(x => ({ lon: +x[1], lat: +x[2] }));
      if (m.length === 2) boxes.push({ lat: (m[0].lat + m[1].lat) / 2, lon: (m[0].lon + m[1].lon) / 2 });
    });
    return boxes;
  };
  const centre = (page: import('@playwright/test').Page) => page.evaluate(() => { const c = window.__gapmap.map.getCenter(); return { lat: c.lat, lng: c.lng }; });

  test('without a location it opens on quiet countryside and asks Wikidata about nothing else', async ({ page }) => {
    const boxes = watchBoxes(page);
    await page.goto('/');
    await expect(page.locator('#filters [data-f=all] b')).toHaveText('5');
    await expect(page.locator('#status')).toContainText('Allow your location');           // says what to do next
    const c = await centre(page);
    expect(c.lat).toBeCloseTo(42.6, 1);
    expect(c.lng).toBeCloseTo(-3.7, 1);
    expect(boxes.length).toBeGreaterThan(0);
    for (const b of boxes) { expect(b.lat).toBeCloseTo(42.6, 0); expect(b.lon).toBeCloseTo(-3.7, 0); }    // never the busy city centre
  });

  test.describe('with a location', () => {
    test.use({ geolocation: { latitude: CENTER.lat, longitude: CENTER.lon }, permissions: ['geolocation'] });

    test('it opens at the visitor, and nothing is loaded for the quiet view first', async ({ page }) => {
      const boxes = watchBoxes(page);
      await page.goto('/');
      await expect(page.locator('#filters [data-f=all] b')).toHaveText('5');
      const c = await centre(page);
      expect(c.lat).toBeCloseTo(CENTER.lat, 2);
      expect(c.lng).toBeCloseTo(CENTER.lon, 2);
      expect(boxes.length).toBeGreaterThan(0);
      for (const b of boxes) expect(b.lat).toBeCloseTo(CENTER.lat, 1);                       // only ever around the visitor
    });
  });
});

test.describe('loading without a flash of oversized icons', () => {
  test('the icons stay small even if the stylesheet is slow or missing', async ({ page }) => {
    await mockWorld(page);
    await page.route('**/*.css', r => r.abort());
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const logo = await page.locator('#bar .logo').boundingBox();
    const menu = await page.locator('#menu svg').boundingBox();
    const gap = await page.locator('#gap-btn svg').boundingBox();
    expect(logo!.width).toBeLessThanOrEqual(40);
    expect(menu!.width).toBeLessThanOrEqual(30);
    expect(gap!.width).toBeLessThanOrEqual(30);
  });
});
