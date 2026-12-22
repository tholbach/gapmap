import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/** The same server, but configured the way a real deployment is: a public https address. */
const dir = mkdtempSync(join(tmpdir(), 'gapmap-https-'));
let app: { request: (path: string, init?: RequestInit, env?: unknown) => Response | Promise<Response> };

beforeAll(async () => {
  vi.stubEnv('GAPMAP_DB', join(dir, 'https.db'));
  vi.stubEnv('SESSION_SECRET', 'a-test-secret-that-is-long-enough-for-anyone');
  vi.stubEnv('BASE_URL', 'https://gapmap.example.org');
  vi.stubEnv('TRUST_PROXY', '1');
  ({ app } = await import('../../server/app'));
});
afterAll(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

describe('with an https BASE_URL', () => {
  it('sends HSTS and tells browsers to upgrade any insecure request', async () => {
    const r = await app.request('/api/me', { headers: { 'X-Forwarded-For': '203.0.113.1' } });
    expect(r.headers.get('strict-transport-security')).toBe('max-age=31536000; includeSubDomains');
    const page = await app.request('/x', { headers: { 'X-Forwarded-For': '203.0.113.1' } });
    expect(page.headers.get('content-security-policy')).toContain('upgrade-insecure-requests');
  });

  it('login cookies are __Host- cookies: Secure, HttpOnly, SameSite=Lax, on "/", with no Domain', async () => {
    vi.stubEnv('DEV_LOGIN', '1');
    try {
      const r = await app.request('/api/auth/dev-login?user=https-user', { headers: { 'X-Forwarded-For': '203.0.113.2' } }, { incoming: { socket: { remoteAddress: '127.0.0.1' } } });
      const c = r.headers.get('set-cookie')!;
      expect(c).toMatch(/^__Host-gm_session=[A-Za-z0-9_-]{43};/);
      for (const attr of ['Secure', 'HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=']) expect(c, attr).toContain(attr);
      expect(c).not.toMatch(/Domain=/i);
    } finally { vi.stubEnv('DEV_LOGIN', ''); }
  });

  it('a session cookie is only recognised under its __Host- name', async () => {
    const { createSession } = await import('../../server/sessions');
    const token = createSession('https-user-2');
    const plain = await app.request('/api/me', { headers: { 'X-Forwarded-For': '203.0.113.3', cookie: `gm_session=${token}` } });
    expect(((await plain.json()) as any).user).toBeNull();
    const prefixed = await app.request('/api/me', { headers: { 'X-Forwarded-For': '203.0.113.3', cookie: `__Host-gm_session=${token}` } });
    expect(((await prefixed.json()) as any).user).toBe('https-user-2');
  });

  it('accepts requests whose Origin is the public address and refuses other origins', async () => {
    const { createSession } = await import('../../server/sessions');
    const cookie = `__Host-gm_session=${createSession('https-user-3')}`;
    const post = (origin: string) => app.request('/api/maps', { method: 'POST', headers: { 'X-Forwarded-For': '203.0.113.4', cookie, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 't', start: { lat: 1, lon: 1, zoom: 3 } }) });
    expect((await post('https://gapmap.example.org')).status).toBe(200);
    expect((await post('http://gapmap.example.org')).status).toBe(403);       // wrong scheme is a different origin
    expect((await post('https://gapmap.example.org.evil.example')).status).toBe(403);
  });
});
