import { DatabaseSync } from 'node:sqlite';
import { expect, test, type Page } from '@playwright/test';
import { CENTER, devLogin, mockWorld, placeItems, seedCampaign, skipWelcome, XSS, XSS2 } from './mocks';

/**
 * Attacks against the production-like server (built files, Content Security Policy, real headers).
 * Project "security" in playwright.config.ts.
 */
const DB = '.e2e-secure/gapmap.db';
const evilCampaign = { title: XSS, description: XSS2, sparql: 'SELECT ?item WHERE { ?item wdt:P31 wd:Q1 } LIMIT 5', props: ['P18'], start: { lat: CENTER.lat, lon: CENTER.lon, zoom: 15 }, categories: [XSS] };

/** Put a campaign whose every text, even its cover photo name, is an attack string straight into the database, with a cached item list to match. */
function seedEvilCampaign() {
  const items = [
    { qid: 'Q101', label: XSS, lat: CENTER.lat + 0.0003, lon: CENTER.lon, have: {} },
    { qid: 'Q201', label: XSS2, lat: CENTER.lat, lon: CENTER.lon + 0.0003, have: { P18: '"onerror=window.__xss=1 x=".jpg' } },
  ];
  seedCampaign(DB, 'evil-campaign', XSS, { ...evilCampaign, cover: 'x" onerror="window.__xss=1 y=".jpg' }, items);
}

/** Record every Content Security Policy violation the browser reports. */
async function watchCsp(page: Page) {
  await page.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective}: ${e.blockedURI}`));
  });
}
const violations = (page: Page) => page.evaluate(() => window.__csp);
const noScriptRan = async (page: Page, where: string) => {
  expect(await page.evaluate(() => window.__xss), `${where}: attack code ran`).toBeUndefined();
  expect(await page.locator('[onerror], [onload], #lists script, #sheet script, #drawer script, #list script, #search-panel script, #editor script').count(), `${where}: injected markup in the page`).toBe(0);
};

test.beforeEach(async ({ page }) => { await skipWelcome(page); await watchCsp(page); });

test.describe('security headers and policy', () => {
  test('pages, assets and API answers carry the right protections', async ({ page }) => {
    const home = await page.request.get('/');
    const h = home.headers();
    expect(h['content-security-policy']).toContain("default-src 'none'");
    expect(h['content-security-policy']).not.toMatch(/unsafe-inline|unsafe-eval/);
    expect(h['x-content-type-options']).toBe('nosniff');
    expect(h['x-frame-options']).toBe('DENY');
    expect(h['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(h['cache-control']).toBe('no-cache');                                // the page itself is always rechecked
    const html = await home.text();
    const asset = /\/assets\/index-[^"]+\.js/.exec(html)![0];
    const js = await page.request.get(asset, { headers: { 'Accept-Encoding': 'gzip' } });
    expect(js.headers()['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(js.headers()['content-encoding']).toBe('gzip');                      // big files are compressed
    expect(js.headers()['content-security-policy']).toBeTruthy();
    const api = await page.request.get('/api/me');
    expect(api.headers()['cache-control']).toBe('no-store');
    expect(api.headers()['cross-origin-resource-policy']).toBe('same-origin');
    const unknown = await page.request.get('/c/anything');                        // nothing there: "not found", but still the app
    expect(unknown.status()).toBe(404);
    expect(await unknown.text()).toContain('id="map"');
  });

  test('the policy is enforced: inline code, string-to-code and foreign servers are blocked', async ({ page }) => {
    await mockWorld(page);
    await page.goto('/');
    // (Playwright's own evaluate is exempt from the policy by design, so the attempts below are run by the page itself.)
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', '<img src="x" onerror="window.__probe = 1">');            // inline event handler
      const s = document.createElement('script'); s.textContent = 'window.__probe = 2'; document.head.append(s);   // inline script
      setTimeout('window.__probe = 3', 0);                                                                       // string turned into code (eval)
      fetch('https://example.org/').catch(() => { window.__probe = undefined; document.title = 'foreign-blocked'; });   // another server
    });
    await page.waitForTimeout(800);
    expect(await page.evaluate(() => window.__probe), 'attack code ran').toBeUndefined();
    await expect(page).toHaveTitle('foreign-blocked');
    const found = (await violations(page)).join(' | ');
    expect(found).toMatch(/script-src[^|]*inline/);                                  // inline script and handler
    expect(found).toMatch(/script-src[^|]*eval/);                                    // string-to-code
    expect(found).toMatch(/connect-src: https:\/\/example\.org/);                     // foreign request
  });

  test('the whole app runs without a single policy violation', async ({ page }) => {
    await mockWorld(page);
    const consoleErrors: string[] = [];
    page.on('console', m => { if (m.type() === 'error' && /Content Security Policy/i.test(m.text())) consoleErrors.push(m.text()); });
    // explore, a place, a Commons image with credits, the photo flow, the search, the menu, the pages
    await page.goto('/');
    await expect(page.locator('#filters [data-f=all] b')).toHaveText('5');
    await page.evaluate(() => { const g = window.__gapmap; g.showSheet(g.items().find(i => i.qid === 'Q201')); });
    await expect(page.locator('#hero-credit')).toContainText('Jane Doe');
    await expect(page.locator('#sheet .hero img')).toBeVisible();
    await page.evaluate(() => { const g = window.__gapmap; g.showSheet(g.items().find(i => i.qid === 'Q101')); });
    await page.locator('#ph-file-gal').setInputFiles('tests/fixtures/with-metadata.jpg');
    await expect(page.locator('#sheet .preview')).toBeVisible();                    // a blob: image
    await page.locator('#sh-close').click();
    await page.locator('#search-btn').click();
    await page.locator('#search-input').fill('Segovia');
    await expect(page.locator('#search-results button')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await page.locator('#menu').click();
    await page.locator('.lang[data-lang=de]').click();                              // reload in another language
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    for (const path of ['/about', '/campaigns']) { await page.goto(path); await page.waitForTimeout(400); }
    await devLogin(page, 'csp-user');
    await page.goto('/maps');
    await page.locator('#nm input').fill('CSP map');
    await page.locator('#nm button').click();
    await page.waitForURL(/\/m\/m-/);
    await page.goto('/new');
    await page.locator('#g-kinds .chip').first().click();
    await page.locator('.mode[data-mode=advanced]').click();
    await page.goto('/maps');
    await page.locator('#list-maps .del').click();                                  // the delete popup is a <dialog>
    await page.locator('dialog.confirm .btn.alt').click();
    expect(await violations(page)).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});

test.describe('the built app', () => {
  test('on a phone the zoom buttons sit below the header and the filters (MapLibre\'s stylesheet comes last in the build and must not win)', async ({ page }) => {
    await mockWorld(page);
    await page.goto('/');
    await expect(page.locator('#filters [data-f=all] b')).toHaveText('5');
    const box = async (sel: string) => (await page.locator(sel).first().boundingBox())!;
    const bar = await box('#bar'), filters = await box('#filters'), zoom = await box('.maplibregl-ctrl-top-right .maplibregl-ctrl-group');
    expect(zoom.y).toBeGreaterThanOrEqual(bar.y + bar.height);
    expect(zoom.y).toBeGreaterThanOrEqual(filters.y + filters.height - 2);
  });

  test('Commons pictures load from every host Wikimedia uses for them (thumbnails come from thumb.wikimedia.org)', async ({ page }) => {
    await mockWorld(page);
    await watchCsp(page);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
    for (const host of ['thumb.wikimedia.org', 'upload.wikimedia.org']) await page.route(`https://${host}/**`, r => r.fulfill({ status: 200, contentType: 'image/png', body: png }));
    await page.goto('/');
    await expect(page.locator('#filters [data-f=all] b')).toHaveText('5');
    const loaded = await page.evaluate(async () => {
      const out: Record<string, number> = {};
      for (const host of ['thumb.wikimedia.org', 'upload.wikimedia.org']) {
        const img = new Image();
        img.src = `https://${host}/wikipedia/commons/thumb/a/ab/X.jpg/320px-X.jpg`;
        await img.decode().catch(() => undefined);
        out[host] = img.naturalWidth;
      }
      return out;
    });
    expect(loaded).toEqual({ 'thumb.wikimedia.org': 1, 'upload.wikimedia.org': 1 });
    expect(await violations(page)).toEqual([]);
  });

  test('the map worker file is shipped and starts (an empty map in production came from a missing worker)', async ({ page }) => {
    await mockWorld(page);
    const problems: string[] = [];
    page.on('console', m => { if (m.type() === 'error' && /Worker failed to load/i.test(m.text())) problems.push(m.text()); });
    const workers: { url: string; type: string }[] = [];
    page.on('response', r => { if (/maplibre-gl-worker/.test(r.url())) workers.push({ url: r.url(), type: r.headers()['content-type'] ?? '' }); });
    await page.goto('/');
    await expect(page.locator('#filters [data-f=all] b')).toHaveText('5');
    await page.waitForTimeout(500);
    expect(problems).toEqual([]);
    expect(workers.length).toBeGreaterThan(0);                                     // the file was requested ...
    for (const w of workers) expect(w.type, w.url).toMatch(/javascript/);          // ... and answered as a script, not as the start page
  });
});

test.describe('stored and reflected XSS: attack strings everywhere user or third-party text is shown', () => {
  test('campaign lists, titles, owners, descriptions and item names are shown as plain text', async ({ page }) => {
    await mockWorld(page, { hostile: true });
    await page.goto('/');                                                           // the server is up
    seedEvilCampaign();
    await page.goto('/campaigns');
    await expect(page.locator('#lists .campcard').first()).toBeVisible();
    await expect(page.locator('#lists')).toContainText('<img src=x onerror=');       // seen literally, not interpreted
    await noScriptRan(page, 'campaign list');

    await page.goto('/c/evil-campaign');
    await expect(page.locator('#title')).toContainText('<img src=x');                 // header title uses text, not markup
    await expect(page.locator('#filters [data-f=all] b')).toHaveText('2');
    await noScriptRan(page, 'campaign page');
    await page.locator('#nearby-btn').click();                                      // the list of nearest items (their names)
    await expect(page.locator('#list li').first()).toBeVisible();
    await expect(page.locator('#list')).toContainText('<img src=x');
    await noScriptRan(page, 'nearby list');
    await page.locator('#list li button').first().click();                          // the place sheet: name, description, credits
    await expect(page.locator('#sheet .poi-head')).toBeVisible();
    await page.waitForTimeout(800);
    await noScriptRan(page, 'place sheet');
    await page.evaluate(() => { const g = window.__gapmap; g.showSheet(g.items().find(i => i.qid === 'Q201')); });   // the one with a photo
    await expect(page.locator('#hero-credit')).toBeVisible();
    await page.waitForTimeout(800);
    await noScriptRan(page, 'photo credit');
    for (const a of await page.locator('#hero-credit a').all()) {
      expect(await a.getAttribute('href'), 'credit link').not.toMatch(/^javascript:/i);              // such links are dropped, not shown
    }
    await page.locator('#menu').click();
    await noScriptRan(page, 'menu');
    expect(await violations(page)).toEqual([]);
  });

  test('place search results are shown as plain text', async ({ page }) => {
    await mockWorld(page, { hostile: true });
    await page.goto('/');
    await page.locator('#search-btn').click();
    await page.locator('#search-input').fill('anything');
    await expect(page.locator('#search-results button')).toHaveCount(1);
    await expect(page.locator('#search-results')).toContainText('<img src=x');
    await noScriptRan(page, 'search results');
  });

  test('the campaign editor and the delete popup show attack strings as text', async ({ page }) => {
    await mockWorld(page, { hostile: true });
    await page.goto('/');
    seedEvilCampaign();
    await devLogin(page, 'whoever');
    // become the owner of the seeded campaign (its owner name is an attack string, too: the session user must match exactly)
    const db = new DatabaseSync(DB); db.prepare('UPDATE campaigns SET owner = ? WHERE slug = ?').run('evil-owner', 'evil-campaign'); db.close();
    await devLogin(page, 'evil-owner');
    await page.goto('/c/evil-campaign/edit');
    await expect(page.locator('#f-title')).toHaveValue(XSS);                         // inside an input value, as text
    await expect(page.locator('#f-desc')).toHaveValue(XSS2);
    await expect(page.locator('#f-cats')).toHaveValue(XSS);
    await noScriptRan(page, 'editor');
    await page.goto('/maps');
    await expect(page.locator('#list-camps .listcard')).toContainText('<img src=x');
    await page.locator('#list-camps .del').click();
    await expect(page.locator('dialog.confirm')).toContainText('<img src=x');         // the popup message is text, too
    await noScriptRan(page, 'delete popup');
    await page.keyboard.press('Escape');
  });

  test('a private map named with an attack string', async ({ page }) => {
    await mockWorld(page);
    await devLogin(page, 'xss-mapper');
    await page.goto('/');
    const slug = await page.evaluate(async (title) => (await (await fetch('/api/maps', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title, start: { lat: 40, lon: -3, zoom: 10 } }) })).json()).slug as string, XSS);
    await page.goto(`/m/${slug}`);
    await expect(page.locator('#title')).toContainText('<img src=x');
    await page.locator('#menu').click();
    await noScriptRan(page, 'private map page and menu');
    await page.goto('/maps');
    await expect(page.locator('#list-maps')).toContainText('<img src=x');
    await noScriptRan(page, 'my maps');
  });
});

test.describe('link previews', () => {
  test('a campaign link carries its own title, description and cover for crawlers, and a hostile one cannot break out of the tags', async ({ page }) => {
    await page.goto('/');
    seedCampaign(DB, 'nice-campaign', 'someone', { title: 'Cemeteries of Castile', description: 'Help photograph them.', sparql: 'SELECT ?item WHERE { ?item wdt:P31 wd:Q1 } LIMIT 5', props: ['P18'], start: { lat: 40, lon: -4, zoom: 8 }, cover: 'Test cover.jpg' }, placeItems());
    const nice = await (await page.request.get('/c/nice-campaign')).text();
    expect(nice).toContain('<meta property="og:title" content="Cemeteries of Castile · GapMap">');
    expect(nice).toContain('og:image" content="https://commons.wikimedia.org/wiki/Special:FilePath/Test_cover.jpg?width=1200"');
    expect(nice).toContain('<title>Cemeteries of Castile · GapMap</title>');
    // without running any script: the campaign is there as text, with its places
    expect(nice).toContain('<h1>Cemeteries of Castile</h1>');
    expect(nice).toMatch(/<li><a href="https:\/\/www\.wikidata\.org\/wiki\/Q\d+"/);
    expect(nice).toContain('application/ld+json');
    seedEvilCampaign();
    const evil = await (await page.request.get('/c/evil-campaign')).text();
    expect(evil).not.toMatch(/<script>window\.__xss/);
    expect(evil).not.toMatch(/<img src=x onerror/);
    expect(evil).not.toMatch(/content="[^"]*"\s+onerror=/);
    expect(evil).toContain('&lt;img src=x onerror=');                               // present, but as harmless text
    // another page and an unknown campaign stay plain
    const missing = await page.request.get('/c/does-not-exist');
    expect(missing.status()).toBe(404);
    expect(await missing.text()).not.toContain('og:title');
    // the home page is rendered too (not handed out as a plain file), and search engines get a map of the site
    expect(await (await page.request.get('/')).text()).toContain('<link rel="canonical"');
    expect((await page.request.get('/robots.txt')).headers()['content-type']).toContain('text/plain');
    const sitemap = await (await page.request.get('/sitemap.xml')).text();
    expect(sitemap).toContain('/c/nice-campaign</loc>');
    expect((await page.request.get('/assets/nope.js')).status()).toBe(404);
  });
});

test.describe('campaign addresses on the server', () => {
  test('the other two opening words lead to the chosen address (permanently, with the view), and the preview names it', async ({ page }) => {
    await page.goto('/');
    seedCampaign(DB, 'monuments-in-castile', 'someone', { title: 'Monuments', description: 'x', prefix: 'of', sparql: 'SELECT ?item WHERE { ?item wdt:P31 wd:Q1 } LIMIT 5', props: ['P18'], start: { lat: 40, lon: -4, zoom: 8 } }, placeItems());
    for (const from of ['/c/monuments-in-castile', '/in/monuments-in-castile/']) {
      const r = await page.request.get(from + '?item=Q101&z=15', { maxRedirects: 0 });
      expect(r.status()).toBe(301);
      expect(r.headers()['location']).toBe('/of/monuments-in-castile?item=Q101&z=15');
    }
    const ok = await page.request.get('/of/monuments-in-castile', { maxRedirects: 0 });
    expect(ok.status()).toBe(200);
    expect(await ok.text()).toMatch(/og:url" content="http:\/\/localhost:\d+\/of\/monuments-in-castile"/);
    expect((await page.request.get('/in/does-not-exist', { maxRedirects: 0 })).status()).toBe(404);     // the app is still served and says so
  });
});

test.describe('attacks from another website', () => {
  test('a forged cross-site request cannot create anything, even with the visitor logged in', async ({ page, context }) => {
    await mockWorld(page);
    await devLogin(page, 'victim');
    await page.goto('/');
    const attackPage = (origin: string) => `<!doctype html><html><body>
      <script>
        fetch('${origin}/api/maps', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ title: 'PWNED-BY-FETCH', start: { lat: 1, lon: 1, zoom: 5 } }) }).catch(() => {});
        fetch('${origin}/api/maps', { method: 'POST', credentials: 'include', mode: 'no-cors', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ title: 'PWNED-NO-CORS', start: { lat: 1, lon: 1, zoom: 5 } }) }).catch(() => {});
      </script>
      <form id="f" method="POST" action="${origin}/api/maps" enctype="text/plain"><input name='{"title":"PWNED-FORM","start":{"lat":1,"lon":1,"zoom":5},"x":"' value='"}'></form>
      <script>setTimeout(() => document.getElementById('f').submit(), 300);</script>
    </body></html>`;
    const origin = new URL(page.url()).origin;
    await context.route('http://evil.test/**', r => r.fulfill({ status: 200, contentType: 'text/html', body: attackPage(origin) }));
    const evil = await context.newPage();
    await evil.goto('http://evil.test/attack');
    await evil.waitForTimeout(1500);
    await evil.close();
    const maps = await page.evaluate(async () => (await (await fetch('/api/my-maps')).json()) as { title: string }[]);
    expect(maps.map(m => m.title).filter(t => t.startsWith('PWNED')), 'the attacker created something').toEqual([]);
  });

  test('another site cannot embed GapMap in a frame (clickjacking)', async ({ page, context }) => {
    const origin = new URL((await page.goto('/'))!.url()).origin;
    await context.route('http://evil.test/**', r => r.fulfill({ status: 200, contentType: 'text/html', body: `<iframe id="v" src="${origin}/" width="400" height="600"></iframe>` }));
    const evil = await context.newPage();
    await evil.goto('http://evil.test/frame');
    await evil.waitForTimeout(1500);
    const framed = evil.frames().find(f => f.url().startsWith(origin));
    const showsApp = framed ? await framed.locator('#bar').count() : 0;
    expect(showsApp, 'the app rendered inside the attacker frame').toBe(0);
    await evil.close();
  });

  test('the login cookie cannot be read by page scripts and is not sent along with cross-site requests', async ({ page, context }) => {
    await mockWorld(page);
    await devLogin(page, 'cookie-user');
    await page.goto('/');
    const cookie = (await context.cookies()).find(c => c.name === 'gm_session')!;
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe('Lax');
    expect(cookie.value).toMatch(/^[A-Za-z0-9_-]{43}$/);                            // 256 random bits, not a name
    expect(await page.evaluate(() => document.cookie)).not.toContain('gm_session');
    expect(cookie.value).not.toContain('cookie-user');
  });

  test('logging out ends the session on the server, even for a copy of the cookie', async ({ page, context, request }) => {
    await mockWorld(page);
    await devLogin(page, 'logout-user');
    await page.goto('/');
    const stolen = (await context.cookies()).find(c => c.name === 'gm_session')!.value;
    const asThief = () => request.get('/api/me', { headers: { cookie: `gm_session=${stolen}` } }).then(r => r.json());
    expect((await asThief()).user).toBe('logout-user');
    await page.evaluate(() => fetch('/api/auth/logout', { method: 'POST' }));
    expect((await asThief()).user).toBeNull();
  });
});
