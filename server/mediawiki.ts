import { I18nError } from '../core/i18n';
import { USER_AGENT } from './ua';

/** Talking to a MediaWiki API with a bearer token. Writing is never retried automatically: a retry could upload twice. */
type Fetch = typeof fetch;

export async function api(url: string, bearer: string | null, init: RequestInit, doFetch: Fetch): Promise<any> {
  const res = await doFetch(url, {
    ...init,
    headers: { 'User-Agent': USER_AGENT, ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), ...(init.headers as Record<string, string> | undefined) },
    signal: AbortSignal.timeout(120_000),
  });
  let body: any = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  if (!res.ok && !body?.error) throw new I18nError('srv.uploadFailed', { reason: `HTTP ${res.status}` });
  return body;
}

/** Turn a MediaWiki error code into a message the photographer can act on. */
export function failure(code: string, info = ''): I18nError {
  if (['permissiondenied', 'blocked', 'autoblocked', 'protectedpage', 'readonly', 'abusefilter-disallowed', 'abusefilter-warning', 'filetype-banned', 'mustbeloggedin'].includes(code)) {
    return new I18nError('srv.uploadDenied', { reason: info || code });
  }
  if (code === 'ratelimited') return new I18nError('srv.uploadRate');
  return new I18nError('srv.uploadFailed', { reason: (info || code).slice(0, 200) });
}

/** The token every edit needs. */
export async function editToken(apiUrl: string, bearer: string, doFetch: Fetch = fetch): Promise<string> {
  const q = new URLSearchParams({ action: 'query', meta: 'tokens', type: 'csrf', format: 'json', formatversion: '2' });
  const d = await api(`${apiUrl}?${q}`, bearer, {}, doFetch);
  if (d?.error) throw failure(d.error.code, d.error.info);
  const token = d?.query?.tokens?.csrftoken;
  if (!token || token === '+\\') throw failure('mustbeloggedin', 'The token is not accepted by this wiki.');
  return token;
}

/** Who the token belongs to (read-only). */
export async function whoami(apiUrl: string, bearer: string, doFetch: Fetch = fetch): Promise<string | null> {
  const q = new URLSearchParams({ action: 'query', meta: 'userinfo', format: 'json', formatversion: '2' });
  const d = await api(`${apiUrl}?${q}`, bearer, {}, doFetch);
  const u = d?.query?.userinfo;
  return u && !u.anon && u.name ? String(u.name) : null;
}

/** Does a file with this name already exist? */
export async function fileExists(apiUrl: string, name: string, doFetch: Fetch = fetch): Promise<boolean> {
  const q = new URLSearchParams({ action: 'query', titles: `File:${name}`, prop: 'info', format: 'json', formatversion: '2' });
  const d = await api(`${apiUrl}?${q}`, null, {}, doFetch);
  const page = d?.query?.pages?.[0];
  return !!page && !page.missing && !page.invalid;
}

export interface Uploaded { filename: string; url: string }

/**
 * Upload one file. No warnings are overridden: if the name is taken or Commons already has the same picture, that comes
 * back as an error for the photographer to decide on.
 */
export async function uploadFile(o: { api: string; bearer: string; filename: string; bytes: Uint8Array; text: string; comment: string }, doFetch: Fetch = fetch): Promise<Uploaded> {
  const token = await editToken(o.api, o.bearer, doFetch);
  const form = new FormData();
  form.set('action', 'upload');
  form.set('format', 'json');
  form.set('formatversion', '2');
  form.set('filename', o.filename);
  form.set('comment', o.comment);
  form.set('text', o.text);
  form.set('watchlist', 'nochange');
  form.set('token', token);
  form.set('file', new Blob([o.bytes as BlobPart], { type: 'image/jpeg' }), o.filename);
  const d = await api(o.api, o.bearer, { method: 'POST', body: form }, doFetch);
  if (d?.error) throw failure(d.error.code, d.error.info);
  const up = d?.upload;
  if (up?.result === 'Success') return { filename: String(up.filename), url: String(up.imageinfo?.descriptionurl ?? '') };
  const w = up?.warnings ?? {};
  if (w.exists || w['exists-normalized'] || w['was-deleted']) throw new I18nError('srv.fileExists');
  if (Array.isArray(w.duplicate) && w.duplicate.length) throw new I18nError('srv.fileDuplicate', { file: String(w.duplicate[0]) });
  throw new I18nError('srv.uploadFailed', { reason: Object.keys(w).join(', ') || String(up?.result ?? 'unknown') });
}
