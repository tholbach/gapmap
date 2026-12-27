/** The GapMap HTTP API. Starting the listener (and serving the built frontend) happens in index.ts. */
import { Hono } from 'hono';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { bodyLimit } from 'hono/body-limit';
import { compress } from 'hono/compress';
import { HTTPException } from 'hono/http-exception';
import { callback, currentUser, devLogin, devLoginEnabled, login, logout } from './auth';
import { deleteCampaign, getCampaign, listCampaigns, listMaps, listOwned, mutateMap, saveCampaign, SLUG_RE } from './db';
import { randomBytes } from 'node:crypto';
import { IMAGE_PROPS, type Campaign } from '../core/types';
import { checkUserQuery } from '../core/validate';
import { checkCategories } from '../core/categories';
import { checkCommonsFile, parseCommonsFile } from '../core/commons';
import { dataView } from '../core/geo';
import { MAX_UPLOAD_BYTES, buildFilePage, validateMeta } from '../core/upload';
import { COMMONS_API, WIKIDATA_API, WIKI_TARGET } from './wikis';
import { fileExists, uploadFile } from './mediawiki';
import { setItemImage } from './wikidata';
import { isPrefix } from '../core/links';
import { sharedRun } from './runs';
import { editSummary } from './summary';
import { cleanUploadedJpeg } from './photo';
import { canUpload, uploadAccess } from './uploadAuth';
import { adminApp, countView, countVisit, isAdmin, recordLink, touchActivity } from './admin';
import { I18nError, errText, t, type Lang } from '../core/i18n';
import type { Context } from 'hono';
import { wdFetch } from './wdqs';
import { CONTACT_URL, SOURCE_URL } from './ua';
import { dropCache, getItems, refresh, refreshWaitSeconds, runCampaign, storeResult, type CachedItems } from './cache';
import { langOf } from './lang';
import { Lru } from './lru';
import { alreadyUploaded, isBlocked, photoHash, recordUpload, uploadRefusal } from './abuse';
import { LIMITS, csrfGuard, clientIp, hit, hostGuard, rateLimit, securityHeaders } from './security';
import { securityLog } from './log';

export const app = new Hono();

// Protective layers, outermost first: our own Host only, security headers, compression, then for the API
// rate limits, cross-site request checks and a size limit before any route runs.
app.use('*', hostGuard);
app.use('*', securityHeaders);
app.use('*', compress());
const limitBody = (maxSize: number) => bodyLimit({ maxSize, onError: c => c.json({ error: t('srv.tooLarge', {}, langOf(c)) }, 413) });
const smallBody = limitBody(64 * 1024), photoBody = limitBody(MAX_UPLOAD_BYTES + 256 * 1024);       // a photo plus its details
app.use('/api/*', rateLimit, csrfGuard, (c, next) => (new URL(c.req.url).pathname === '/api/upload' ? photoBody(c, next) : smallBody(c, next)));

/** Anything unexpected is logged here and answered with a plain message: no stack traces or internals for the visitor. */
app.onError((err, c) => {
  if (err instanceof HTTPException) return err.getResponse();
  securityLog('server_error', { path: new URL(c.req.url).pathname, error: String((err as Error)?.message ?? err).slice(0, 200) });
  return c.json({ error: t('srv.internal', {}, langOf(c)) }, 500);
});
app.notFound(c => (new URL(c.req.url).pathname.startsWith('/api/') ? c.json({ error: t('srv.notFound', {}, langOf(c)) }, 404) : c.text('Not found', 404)));

app.get('/api/auth/login', login);
app.get('/api/auth/callback', callback);
app.post('/api/auth/logout', logout);
app.get('/api/auth/dev-login', devLogin);
app.get('/api/me', async c => {
  const user = currentUser(c);
  if (user) touchActivity(user);
  countVisit(c.req.header('x-page'), c.req.header('user-agent'), c.req.header('x-ref'));    // the app sends x-page once, when it starts
  // canUpload: may this person upload photos right now? uploadTarget: where they would go ("test" = Test Commons).
  return c.json({ user, ...(isAdmin(user) ? { admin: true } : {}), devLogin: devLoginEnabled(c), canUpload: await canUpload(user), uploadTarget: WIKI_TARGET });
});
// Public facts for the About page (empty until the operator sets them in .env).
app.get('/api/config', c => c.json({ contact: CONTACT_URL || null, source: SOURCE_URL || null }));

app.route('/api/admin', adminApp);
app.get('/api/campaigns', c => c.json(listCampaigns()));
/** Public campaigns are visible to everyone. Private maps only to their owner (others get the same answer as for a missing map). */
const canView = (camp: Campaign, user: string | null) => camp.visibility !== 'private' || camp.owner === user;

app.get('/api/campaigns/:slug', c => {
  const camp = getCampaign(c.req.param('slug'));
  if (camp && camp.visibility !== 'private') countView(camp.slug);
  return camp && canView(camp, currentUser(c)) ? c.json(camp) : c.json({ error: t('srv.notFound', {}, langOf(c)) }, 404);
});

// ---- private maps: a name plus hand-picked Wikidata items, visible to the owner only
const MAX_CAMPAIGNS = 25;
const MAX_MAPS = 50, MAX_MAP_ITEMS = 500, QID_RE = /^Q[1-9]\d{0,12}$/;
const mapName = (v: unknown) => { const s = String(v ?? '').trim(); return s && s.length <= 100 ? s : null; };

app.get('/api/my-maps', c => {
  const user = currentUser(c);
  return user ? c.json(listMaps(user)) : c.json({ error: t('srv.login', {}, langOf(c)) }, 401);
});

app.get('/api/my-campaigns', c => {
  const user = currentUser(c);
  return user ? c.json(listOwned(user)) : c.json({ error: t('srv.login', {}, langOf(c)) }, 401);
});

app.post('/api/maps', async c => {
  const user = currentUser(c), lang = langOf(c);
  if (!user) return c.json({ error: t('srv.login', {}, lang) }, 401);
  const b: any = await c.req.json().catch(() => null);
  const title = mapName(b?.title);
  if (!title) return c.json({ error: t('srv.mapName', {}, lang) }, 400);
  const s = b?.start ?? {};
  if (![s.lat, s.lon, s.zoom].every((n: unknown) => typeof n === 'number' && isFinite(n))) return c.json({ error: t('srv.start', {}, lang) }, 400);
  if (isBlocked(user)) return c.json({ error: t('srv.blocked', {}, lang) }, 403);
  if (listMaps(user).length >= MAX_MAPS) return c.json({ error: t('srv.mapLimit', {}, lang) }, 422);
  const slug = `m-${randomBytes(5).toString('hex')}`;
  saveCampaign({ slug, title, description: '', sparql: '', props: ['P18'], start: { lat: s.lat, lon: s.lon, zoom: s.zoom }, items: [], visibility: 'private' }, user);
  return c.json({ slug, title });
});

app.patch('/api/maps/:slug', async c => {
  const user = currentUser(c), lang = langOf(c);
  if (!user) return c.json({ error: t('srv.login', {}, lang) }, 401);
  const title = mapName(((await c.req.json().catch(() => null)) as any)?.title);
  if (!title) return c.json({ error: t('srv.mapName', {}, lang) }, 400);
  const r = mutateMap(c.req.param('slug'), user, m => ({ ...m, title }));
  return r ? c.json({ ok: true }) : c.json({ error: t('srv.notYours', {}, lang) }, 404);
});

app.post('/api/maps/:slug/items', async c => {
  const user = currentUser(c), lang = langOf(c);
  if (!user) return c.json({ error: t('srv.login', {}, lang) }, 401);
  const qid = String(((await c.req.json().catch(() => null)) as any)?.qid ?? '');
  if (!QID_RE.test(qid)) return c.json({ error: t('srv.badQid', {}, lang) }, 400);
  const r = mutateMap(c.req.param('slug'), user, m => {
    const items = [...new Set([...(m.items ?? []), qid])];
    return items.length > MAX_MAP_ITEMS ? t('srv.itemLimit', {}, lang) : { ...m, items };
  });
  if (r === null) return c.json({ error: t('srv.notYours', {}, lang) }, 404);
  return typeof r === 'string' ? c.json({ error: r }, 422) : c.json({ items: r.items });
});

app.delete('/api/maps/:slug/items/:qid', c => {
  const user = currentUser(c), lang = langOf(c);
  if (!user) return c.json({ error: t('srv.login', {}, lang) }, 401);
  const qid = c.req.param('qid');
  const r = mutateMap(c.req.param('slug'), user, m => ({ ...m, items: (m.items ?? []).filter(q => q !== qid) }));
  return r && typeof r !== 'string' ? c.json({ items: r.items }) : c.json({ error: t('srv.notYours', {}, lang) }, 404);
});

function validate(b: any, lang: Lang): Campaign | string {
  const m = (k: Parameters<typeof t>[0]) => t(k, {}, lang);
  if (!b || typeof b !== 'object') return m('srv.invalidBody');
  if (!SLUG_RE.test(b.slug ?? '')) return m('srv.slug');
  if (!b.title || String(b.title).length > 100) return m('srv.title');
  const chk = checkUserQuery(String(b.sparql ?? ''), lang);
  if (!chk.ok) return chk.problems[0];
  if (String(b.sparql).length > 5000) return m('srv.tooLong');
  const valid = IMAGE_PROPS.map(p => p.id);
  const props = Array.isArray(b.props) ? b.props.filter((p: string) => valid.includes(p)) : [];
  if (!props.length) return m('srv.needProp');
  const s = b.start ?? {};
  if (![s.lat, s.lon, s.zoom].every(n => typeof n === 'number' && isFinite(n))) return m('srv.start');
  const categories = (Array.isArray(b.categories) ? b.categories : [])
    .map((c: unknown) => String(c).replace(/^\s*Category:/i, '').replace(/_/g, ' ').trim()).filter(Boolean);
  if (categories.length > 10 || categories.some((c: string) => c.length > 200 || /[\[\]{}|<>#]/.test(c))) return m('srv.cats');
  if (b.prefix !== undefined && !isPrefix(b.prefix)) return m('srv.slug');
  if (b.visibility !== undefined && b.visibility !== 'public' && b.visibility !== 'unlisted') return m('srv.visibility');
  if (b.startMode !== undefined && b.startMode !== 'data' && b.startMode !== 'view') return m('srv.start');
  let cover: string | undefined;
  if (b.cover !== undefined && b.cover !== null && String(b.cover).trim() !== '') {
    cover = parseCommonsFile(String(b.cover)) ?? undefined;
    if (!cover) return m('srv.badCover');
  }
  return {
    slug: b.slug, ...(b.prefix && b.prefix !== 'c' ? { prefix: b.prefix } : {}), ...(b.visibility === 'unlisted' ? { visibility: 'unlisted' as const } : {}), title: String(b.title), description: String(b.description ?? '').slice(0, 1000),
    sparql: String(b.sparql), props, start: { lat: s.lat, lon: s.lon, zoom: s.zoom }, categories: [...new Set<string>(categories)], ...(cover ? { cover } : {}), ...(b.startMode ? { startMode: b.startMode } : {}),
  };
}

// One Wikidata run at a time per user, and at most one every 10 seconds.
const userRuns = new Map<string, { busy: boolean; last: number }>();
async function limited<T>(user: string, fn: () => Promise<T>): Promise<T | 'busy'> {
  const st = userRuns.get(user) ?? { busy: false, last: 0 };
  userRuns.set(user, st);
  if (st.busy || Date.now() - st.last < 10_000) return 'busy';
  st.busy = true;
  try { return await fn(); } finally { st.busy = false; st.last = Date.now(); }
}
/** "Wait a moment": says how many seconds, so the editor's automatic test can try again by itself. */
const busy = (c: Context, user?: string) => {
  const st = user ? userRuns.get(user) : undefined;
  const wait = st ? (st.busy ? 5 : Math.max(1, Math.ceil((10_000 - (Date.now() - st.last)) / 1000))) : 5;
  return c.json({ error: t('srv.busy', {}, langOf(c)), busy: true, retryAfter: wait }, 429, { 'Retry-After': String(wait) });
};
/** A failure that says nothing about the query itself: Wikidata too slow, too busy or not reachable. */
const retryable = (e: unknown) => (e instanceof I18nError && (e.key === 'err.slow' || e.key === 'err.rate')) || ['TimeoutError', 'AbortError', 'TypeError'].includes((e as Error)?.name);
/** Who had a check fail for such a reason, and when: only then may a campaign be saved without the check. */
const unverifiedOk = new Map<string, number>();
const failKey = (user: string, sig: string) => `${user}\n${sig}`;

// Test a query without saving it (the editor's "Test query" button).
app.post('/api/test', async c => {
  const user = currentUser(c);
  if (!user) return c.json({ error: t('srv.login', {}, langOf(c)) }, 401);
  const b: any = await c.req.json().catch(() => null);
  const chk = checkUserQuery(String(b?.sparql ?? ''), langOf(c));
  if (!chk.ok) return c.json({ error: chk.problems[0] }, 400);
  const props = (Array.isArray(b?.props) ? b.props : []).filter((p: string) => IMAGE_PROPS.some(i => i.id === p));
  if (!props.length) return c.json({ error: t('srv.needProp', {}, langOf(c)) }, 400);
  try {
    const s = await sharedRun({ sparql: b.sparql, props }, runCampaign, fn => limited(user, fn));
    if (s === 'busy') return busy(c, user);
    const r = s.items;
    const missing = r.filter(i => props.some((p: string) => !i.have[p])).length;
    return c.json({ items: r.length, missing, warnings: chk.tips });
  } catch (e) {
    if (retryable(e)) {
      unverifiedOk.set(failKey(user, JSON.stringify([String(b.sparql), [...props].sort()])), Date.now());      // the person may now save this query anyway
      return c.json({ error: errText(e, langOf(c)), retryable: true }, 503);
    }
    return c.json({ error: errText(e, langOf(c)) }, 422);
  }
});

app.put('/api/campaigns/:slug', async c => {
  const user = currentUser(c);
  if (!user) return c.json({ error: t('srv.login', {}, langOf(c)) }, 401);
  const body: any = await c.req.json().catch(() => null);
  const lang = langOf(c);
  const v = validate({ ...body, slug: c.req.param('slug') }, lang);
  if (typeof v === 'string') return c.json({ error: v }, 400);

  if (isBlocked(user)) return c.json({ error: t('srv.blocked', {}, lang) }, 403);
  const existing = getCampaign(v.slug);
  if (existing && existing.owner !== user) return c.json({ error: t('srv.otherOwner', {}, lang) }, 403);
  if (existing?.visibility === 'private') return c.json({ error: t('srv.isPrivateMap', {}, lang) }, 400);
  if (existing && c.req.query('create') === '1') return c.json({ error: t('srv.slugUsed', {}, lang) }, 409);
  // A person can only have so many public campaigns (checked before anything is sent to Wikidata).
  if (!existing && listOwned(user).length >= MAX_CAMPAIGNS) return c.json({ error: t('srv.campaignLimit', {}, lang) }, 422);

  // Fixed categories must be real, current Commons categories (no red links, no category redirects).
  if (v.categories?.length) {
    try {
      const bad = (await checkCategories(v.categories, { fetch: wdFetch })).filter(i => !i.exists || i.softRedirect);
      if (bad.length) return c.json({ error: t('srv.badCats', { list: bad.map(i => `${i.name} (${t(i.softRedirect ? 'srv.isRedirect' : 'srv.notExist', {}, lang)})`).join(', ') }, lang) }, 422);
    } catch { return c.json({ error: t('srv.catCheckFail', {}, lang) }, 502); }
  }

  // The cover photo must be a real picture on Commons (checked when it is new or changed). The canonical name is stored.
  if (v.cover && v.cover !== existing?.cover) {
    try {
      const f = await checkCommonsFile(v.cover, wdFetch);
      if (!f.exists || !f.image) return c.json({ error: t('srv.badCover', {}, lang) }, 422);
      v.cover = f.name;
    } catch { return c.json({ error: t('srv.coverCheckFail', {}, lang) }, 502); }
  }

  // Gate: a new or changed query must run successfully on Wikidata and return something.
  const changed = !existing || existing.sparql !== v.sparql || [...existing.props].sort().join() !== [...v.props].sort().join();
  let items = null;
  // Wikidata being slow says nothing about the query. After such a failure the person may save anyway ("unverified"); the
  // places are then loaded in the background. Only for that very query, and only shortly after the failed check.
  const unverified = body?.unverified === true && changed && (unverifiedOk.get(failKey(user, JSON.stringify([v.sparql, [...v.props].sort()]))) ?? 0) > Date.now() - 30 * 60_000;
  if (changed && !unverified) {
    try {
      const s = await sharedRun(v, runCampaign, fn => limited(user, fn));
      if (s === 'busy') return busy(c, user);
      if (!s.items.length) return c.json({ error: t('srv.noItems', {}, lang) }, 422);
      items = s.items;
    } catch (e) {
      if (retryable(e)) {
        unverifiedOk.set(failKey(user, JSON.stringify([v.sparql, [...v.props].sort()])), Date.now());
        return c.json({ error: t('srv.notSaved', { msg: errText(e, lang) }, lang), retryable: true }, 503);
      }
      return c.json({ error: t('srv.notSaved', { msg: errText(e, lang) }, lang) }, 422);
    }
  }
  // "Show all places": the stored start view becomes the middle of the data (the app also refits when it loads the places).
  if (v.startMode !== 'view' && items?.length) v.start = dataView(items);
  const r = saveCampaign(v, user);
  if (items) storeResult(v, items);
  else if (unverified) void refresh(v).catch(() => { /* the campaign page shows the error and retries */ });
  return c.json({ result: r, items: items?.length ?? null, unverified: unverified || undefined });
});

const gzipAsync = promisify(gzip);
/** Compressed answers for popular lists: compressing 2 MB per request would be the server's biggest cost. */
const gzipCache = new Lru<Buffer>(80, 64 * 1024 * 1024, b => b.length);

/**
 * Upload one photo to Commons. The photo and its details come as one multipart request. The server checks everything again,
 * cleans the photo again, writes the file page itself (the author is always the logged-in account), and uploads with the
 * account's own token. Nothing is stored here: the photo only passes through.
 */
app.post('/api/upload', async c => {
  const user = currentUser(c), lang = langOf(c);
  if (!user) return c.json({ error: t('srv.login', {}, lang) }, 401);
  let access;
  try { access = await uploadAccess(user, { explain: true }); } catch (e) { return c.json({ error: errText(e, lang) }, 403); }
  if (!access) return c.json({ error: t('srv.uploadOff', {}, lang) }, 403);
  const refusal = uploadRefusal(user);
  if (refusal) {
    securityLog('upload_refused', { user, reason: refusal });
    return c.json({ error: t(refusal === 'blocked' ? 'srv.blocked' : refusal === 'daily' ? 'srv.uploadDaily' : 'srv.uploadBusy', {}, lang) }, refusal === 'blocked' ? 403 : 429);
  }
  if (hit(`upload:u:${user}`, LIMITS.uploadPerHourUser, 3600_000) || hit(`upload:ip:${clientIp(c)}`, LIMITS.uploadPerHourIp, 3600_000)) {
    securityLog('upload_rate_limited', { user });
    return c.json({ error: t('srv.uploadRate', {}, lang) }, 429);
  }

  const form = await c.req.parseBody().catch(() => null);
  const file = form?.file;
  if (!form || !(file instanceof File)) return c.json({ error: t('srv.badUpload', {}, lang) }, 400);
  if (file.size > MAX_UPLOAD_BYTES) return c.json({ error: t('srv.tooLarge', {}, lang) }, 413);
  let raw: unknown;
  try { raw = JSON.parse(String(form.meta ?? '')); } catch { return c.json({ error: t('srv.badUpload', {}, lang) }, 400); }
  const checked = validateMeta(raw);
  if (!checked.ok) return c.json({ error: t(checked.key, {}, lang) }, 400);
  const meta = checked.meta;

  try {
    const original = new Uint8Array(await file.arrayBuffer());
    const hash = photoHash(original);
    if (alreadyUploaded(hash)) return c.json({ error: t('srv.duplicatePhoto', {}, lang) }, 409);
    const bytes = await cleanUploadedJpeg(original, meta.location);
    if (meta.categories.length) {                                          // only real categories, never red links
      const bad = (await checkCategories(meta.categories, { fetch: wdFetch })).filter(i => !i.exists || i.softRedirect);
      if (bad.length) return c.json({ error: t('srv.badCats', { list: bad.map(i => i.name).join(', ') }, lang) }, 422);
    }
    if (await fileExists(COMMONS_API, meta.title)) return c.json({ error: t('srv.fileExists', {}, lang) }, 409);
    const done = await uploadFile({ api: COMMONS_API, bearer: access.token, filename: meta.title, bytes, text: buildFilePage(meta, access.account), comment: editSummary('Uploaded') });
    recordUpload(user, hash, done.filename, meta.qid);
    securityLog('upload', { user, file: done.filename, target: WIKI_TARGET });
    return c.json({ filename: done.filename, url: done.url });
  } catch (e) {
    if (e instanceof I18nError) return c.json({ error: errText(e, lang) }, 422);       // a reason the photographer can act on
    securityLog('upload_error', { user, error: String((e as Error)?.message ?? e).slice(0, 200) });
    return c.json({ error: t('srv.internal', {}, lang) }, 500);                          // anything else stays inside
  }
});

/** Step two of an upload: put the new file on the Wikidata item as its image, but only if the item has none. */
app.post('/api/item-image', async c => {
  const user = currentUser(c), lang = langOf(c);
  if (!user) return c.json({ error: t('srv.login', {}, lang) }, 401);
  let access;
  try { access = await uploadAccess(user, { explain: true }); } catch (e) { return c.json({ error: errText(e, lang) }, 403); }
  if (!access) return c.json({ error: t('srv.uploadOff', {}, lang) }, 403);
  if (isBlocked(user)) return c.json({ error: t('srv.blocked', {}, lang) }, 403);
  const b: any = await c.req.json().catch(() => null);
  const qid = typeof b?.qid === 'string' && QID_RE.test(b.qid) ? b.qid : null;
  const filename = typeof b?.filename === 'string' ? b.filename.trim() : '';
  if (!qid || !filename || filename.length > 240 || /[\u0000-\u001f#<>[\]{|}]/.test(filename) || filename.includes(':')) return c.json({ error: t('srv.badUpload', {}, lang) }, 400);
  const existing = b?.existing === true;
  // Linking somebody else's photo is easier to get wrong than linking your own upload, so it has its own, tighter allowance.
  if (existing && hit(`link:u:${user}`, LIMITS.linkPerHourUser, 3600_000)) {
    securityLog('link_rate_limited', { user });
    return c.json({ error: t('srv.linkRate', {}, lang) }, 429);
  }
  try {
    const status = await setItemImage({ wikidataApi: WIKIDATA_API, commonsApi: COMMONS_API, bearer: access.token, account: access.account, qid, filename, existing,
      comment: editSummary(existing ? 'Linked an existing Commons photo as image' : 'Added image') });
    securityLog('item_image', { user, qid, status, existing, target: WIKI_TARGET });
    if (status === 'set') recordLink(user, qid, filename, existing);
    return c.json({ status });
  } catch (e) {
    if (e instanceof I18nError) { securityLog('item_image_refused', { user, qid, existing, reason: e.message.slice(0, 300) }); return c.json({ error: errText(e, lang) }, 422); }
    securityLog('item_image_error', { user, error: String((e as Error)?.message ?? e).slice(0, 200) });
    return c.json({ error: t('srv.internal', {}, lang) }, 500);
  }
});

/**
 * The item list as stored, with a validator so browsers and shared caches can skip the download. "Has it changed?"
 * is answered without reading the list. Public campaigns may be cached briefly by anyone; private ones never.
 */
async function itemsResponse(c: Context, camp: Campaign, r: CachedItems) {
  const etag = `W/"${r.updated}-${r.stale ? 1 : 0}-${r.error ? 1 : 0}"`;
  const headers: Record<string, string> = { ETag: etag, Vary: 'X-Lang, Accept-Encoding', 'Cache-Control': camp.visibility === 'private' ? 'private, no-store' : 'public, max-age=30, stale-while-revalidate=120' };
  if (c.req.header('if-none-match') === etag) return c.body(null, 304, headers);

  const body = `{"items":${r.itemsJson()},"updated":${r.updated},"stale":${r.stale},"error":${JSON.stringify(r.error)}}`;
  headers['Content-Type'] = 'application/json';
  if (/\bgzip\b/.test(c.req.header('accept-encoding') ?? '')) {
    const key = `${camp.slug}:${r.updated}:${r.stale}:${r.error ?? ''}`;
    let packed = gzipCache.get(key);
    if (!packed) { packed = await gzipAsync(body); gzipCache.set(key, packed); }
    return c.body(new Uint8Array(packed), 200, { ...headers, 'Content-Encoding': 'gzip' });
  }
  return c.body(body, 200, headers);
}

// Cached items for a campaign (fast). Wikidata is only contacted on the first load or in the background.
app.get('/api/campaigns/:slug/items', async c => {
  const camp = getCampaign(c.req.param('slug'));
  if (!camp || !canView(camp, currentUser(c))) return c.json({ error: t('srv.notFound', {}, langOf(c)) }, 404);
  try { return await itemsResponse(c, camp, await getItems(camp, langOf(c))); }
  catch (e) { return c.json({ error: errText(e, langOf(c)) }, 502); }
});

app.post('/api/campaigns/:slug/refresh', async c => {
  const user = currentUser(c);
  if (!user) return c.json({ error: t('srv.login', {}, langOf(c)) }, 401);
  const camp = getCampaign(c.req.param('slug'));
  if (!camp || camp.owner !== user) return c.json({ error: t('srv.notYours', {}, langOf(c)) }, 404);
  const wait = refreshWaitSeconds(camp.slug);
  if (wait) return c.json({ error: t('srv.refreshedRecently', { s: wait }, langOf(c)) }, 429);
  try { await refresh(camp); return await itemsResponse(c, camp, await getItems(camp, langOf(c))); }
  catch (e) { return c.json({ error: errText(e, langOf(c)) }, 502); }
});

app.delete('/api/campaigns/:slug', c => {
  const user = currentUser(c);
  if (!user) return c.json({ error: t('srv.login', {}, langOf(c)) }, 401);
  const slug = c.req.param('slug');
  return deleteCampaign(slug, user) ? (dropCache(slug), c.json({ ok: true })) : c.json({ error: t('srv.notYours', {}, langOf(c)) }, 404);
});
