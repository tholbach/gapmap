/**
 * What can my personal Wikimedia access token do on the TEST wikis?
 *
 *   1. Put the token (from the "owner-only" OAuth 2.0 client you registered) into .env as  WM_ACCESS_TOKEN=...
 *   2. npm run check:token
 *
 * Read-only: it only asks "who am I and which rights do I have", never edits anything, only talks to the two test wikis
 * listed below, and never prints the token. Do not paste the token anywhere else (chat, tickets, screenshots).
 */
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** The only places this script will ever talk to. Production Commons and Wikidata are deliberately not here. */
export const TARGETS = [
  { name: 'Test Commons', api: 'https://test-commons.wikimedia.org/w/api.php' },
  { name: 'Test Wikidata', api: 'https://test.wikidata.org/w/api.php' },
] as const;

/** Rights the upload and the Wikidata update need. */
export const NEEDED = ['upload', 'reupload', 'edit', 'createpage'] as const;

export interface WikiReport {
  wiki: string;
  /** ok: the token works here. not-accepted: the wiki does not know the token or the client is not allowed on it. error: something else went wrong. */
  status: 'ok' | 'not-accepted' | 'error';
  user?: string;
  rights?: Record<string, boolean>;
  /** The wiki handed out an edit token, which only happens when writing is possible. */
  canWrite?: boolean;
  detail?: string;
}

export async function checkToken(token: string, doFetch: typeof fetch = fetch): Promise<WikiReport[]> {
  const hide = (s: string) => s.split(token).join('***');
  const reports: WikiReport[] = [];
  for (const target of TARGETS) {
    const params = new URLSearchParams({ action: 'query', meta: 'userinfo|tokens', uiprop: 'rights|groups', type: 'csrf', format: 'json', formatversion: '2' });
    try {
      const res = await doFetch(`${target.api}?${params}`, { headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'GapMap/0.1 (token check, read-only)' } });
      const body = (await res.json().catch(() => ({}))) as any;
      if (body.error || !res.ok) {
        reports.push({ wiki: target.name, status: res.status === 401 || res.status === 403 || /oauth|token|authoriz/i.test(String(body.error?.code)) ? 'not-accepted' : 'error', detail: hide(`${body.error?.code ?? 'HTTP ' + res.status}: ${String(body.error?.info ?? '').slice(0, 160)}`) });
        continue;
      }
      const info = body.query?.userinfo ?? {};
      if (info.anon || !info.name) { reports.push({ wiki: target.name, status: 'not-accepted', detail: 'the wiki treats the request as not logged in (token unknown here, or the client is not allowed on this wiki)' }); continue; }
      const have = new Set<string>(info.rights ?? []);
      reports.push({
        wiki: target.name, status: 'ok', user: String(info.name),
        rights: Object.fromEntries(NEEDED.map(r => [r, have.has(r)])),
        canWrite: !!body.query?.tokens?.csrftoken && body.query.tokens.csrftoken !== '+\\',
      });
    } catch (e) {
      reports.push({ wiki: target.name, status: 'error', detail: hide(String((e as Error).message)).slice(0, 160) });
    }
  }
  return reports;
}

export function describe(reports: WikiReport[]): string {
  return reports.map(r => {
    if (r.status !== 'ok') return `${r.wiki}: ${r.status === 'not-accepted' ? 'TOKEN NOT ACCEPTED' : 'ERROR'}\n   ${r.detail ?? ''}`;
    const rights = Object.entries(r.rights ?? {}).map(([k, v]) => `${v ? 'yes' : 'NO '}  ${k}`).join('\n   ');
    return `${r.wiki}: token works, you are "${r.user}"\n   ${rights}\n   edit token available: ${r.canWrite ? 'yes' : 'NO'}`;
  }).join('\n\n');
}

async function main() {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const token = process.env.WM_ACCESS_TOKEN?.trim();
  if (!token) {
    console.error('WM_ACCESS_TOKEN is not set. Add it to .env (never to a file that is committed), then run this again.');
    process.exit(2);
  }
  console.log(describe(await checkToken(token)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
