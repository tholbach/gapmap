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

test.describe('the explore map', () => {
  test.beforeEach(async ({ page }) => { await skipWelcome(page); });

  test('loads the items around the view and counts them by photo status', async ({ page }) => {
    await exploreReady(page);
    await expect(chip(page, 'missing')).toHaveText('3');
    await expect(chip(page, 'done')).toHaveText('2');
    await expect(page.locator('#title')).toHaveText('GapMap');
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
    await expect(page).toHaveURL(/\/m\/m-[0-9a-f]{10}$/);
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
    await expect(page.locator('#lists a[href="/new"]')).toBeVisible();
    await page.locator('#menu').click();
    await expect(page.locator('#drawer a[href="/new"]')).toBeVisible();
    await page.locator('#drawer a[href="/new"]').click();
    await expect(page.locator('#editor h2')).toHaveText('New campaign');
    await expect(page.locator('.mode.on')).toContainText('Easy');
    await page.locator('.mode[data-mode=advanced]').click();
    await expect(page.locator('#f-sparql')).toBeVisible();
    await expect(page.locator('#g-kinds')).toBeHidden();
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
    await expect(page).toHaveURL(/\/c\/covered$/);
  });

  test('opening a campaign shows its welcome card once, and the menu brings it back', async ({ page }) => {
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
