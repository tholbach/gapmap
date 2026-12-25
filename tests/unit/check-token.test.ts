import { describe, expect, it } from 'vitest';
import { checkToken, describe as describeReports, NEEDED, TARGETS } from '../../scripts/check-token';

const TOKEN = 'SECRET-TOKEN-0123456789abcdef';

/** A fake wiki API that answers according to the host. */
function wikis(answer: (host: string) => { status?: number; body: unknown }) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fn = (async (url: string, init?: RequestInit) => {
    calls.push({ url, headers: init?.headers as Record<string, string> });
    const a = answer(new URL(url).hostname);
    return { ok: (a.status ?? 200) < 400, status: a.status ?? 200, json: async () => a.body };
  }) as unknown as typeof fetch;
  return { fn, calls };
}
const loggedIn = (rights: string[], csrf = 'abc123+\\') => ({ body: { query: { userinfo: { id: 7, name: 'Tester', rights }, tokens: { csrftoken: csrf } } } });

describe('token check (read-only, test wikis only)', () => {
  it('reports who you are, which needed rights are there and whether writing is possible', async () => {
    const { fn } = wikis(() => loggedIn(['read', 'edit', 'createpage', 'upload']));
    const [commons] = await checkToken(TOKEN, fn);
    expect(commons).toMatchObject({ wiki: 'Test Commons', status: 'ok', user: 'Tester', canWrite: true });
    expect(commons.rights).toEqual({ upload: true, reupload: false, edit: true, createpage: true });
  });

  it('shows missing rights as missing (a token with basic rights only cannot upload)', async () => {
    const { fn } = wikis(() => loggedIn(['read']));
    const [r] = await checkToken(TOKEN, fn);
    expect(r.rights).toEqual({ upload: false, reupload: false, edit: false, createpage: false });
    expect(describeReports([r])).toContain('NO   upload');
  });

  it('recognises a wiki that does not accept the token', async () => {
    const anon = wikis(() => ({ body: { query: { userinfo: { id: 0, name: '1.2.3.4', anon: true }, tokens: { csrftoken: '+\\' } } } }));
    expect((await checkToken(TOKEN, anon.fn))[0].status).toBe('not-accepted');
    const err = wikis(() => ({ status: 401, body: { error: { code: 'mwoauth-invalid-authorization', info: 'Invalid access token' } } }));
    const [r] = await checkToken(TOKEN, err.fn);
    expect(r.status).toBe('not-accepted');
    expect(r.detail).toContain('mwoauth-invalid-authorization');
  });

  it('keeps going when one wiki is unreachable', async () => {
    let n = 0;
    const fn = (async () => { if (n++ === 0) throw new Error('network down'); return { ok: true, status: 200, json: async () => loggedIn(['edit', 'upload']).body }; }) as unknown as typeof fetch;
    const reports = await checkToken(TOKEN, fn);
    expect(reports.map(r => r.status)).toEqual(['error', 'ok']);
  });

  it('only ever talks to the two test wikis, only asks questions, and sends the token as a header', async () => {
    const { fn, calls } = wikis(() => loggedIn(['edit']));
    await checkToken(TOKEN, fn);
    expect(calls.map(c => new URL(c.url).hostname).sort()).toEqual(['test-commons.wikimedia.org', 'test.wikidata.org']);
    expect(TARGETS.every(t => t.api.includes('test'))).toBe(true);
    for (const c of calls) {
      expect(new URL(c.url).searchParams.get('action')).toBe('query');              // a question, never an edit
      expect(c.url).not.toContain(TOKEN);                                          // not in the address
      expect(c.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    }
    expect(NEEDED).toContain('upload');
  });

  it('never lets the token reach the output, even if a wiki echoes it back', async () => {
    const echo = wikis(() => ({ status: 400, body: { error: { code: 'badtoken', info: `Bad credentials ${TOKEN} rejected` } } }));
    const reports = await checkToken(TOKEN, echo.fn);
    expect(JSON.stringify(reports)).not.toContain(TOKEN);
    expect(describeReports(reports)).not.toContain(TOKEN);
    const ok = await checkToken(TOKEN, wikis(() => loggedIn(['edit'], TOKEN)).fn);
    expect(JSON.stringify(ok)).not.toContain(TOKEN);                               // the edit token is not printed either
  });
});
