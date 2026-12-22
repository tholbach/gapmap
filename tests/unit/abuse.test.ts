import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'gapmap-abuse-'));
let abuse: typeof import('../../server/abuse');
let sqlite: typeof import('../../server/db').sqlite;

beforeAll(async () => {
  vi.stubEnv('GAPMAP_DB', join(dir, 'abuse.db'));
  abuse = await import('../../server/abuse');
  ({ sqlite } = await import('../../server/db'));
});
beforeEach(() => { sqlite.exec('DELETE FROM uploads'); vi.stubEnv('BLOCKED_USERS', ''); vi.stubEnv('UPLOAD_DAILY_LIMIT', ''); vi.stubEnv('UPLOAD_DAILY_LIMIT_GLOBAL', ''); });
afterAll(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

describe('misuse protection', () => {
  it('lets a fresh account upload', () => expect(abuse.uploadRefusal('Anna')).toBeNull());

  it('stops an account at its daily limit, but not others', () => {
    vi.stubEnv('UPLOAD_DAILY_LIMIT', '2');
    abuse.recordUpload('Anna', 'h1', 'A.jpg', 'Q1'); abuse.recordUpload('Anna', 'h2', 'B.jpg', 'Q2');
    expect(abuse.uploadRefusal('Anna')).toBe('daily');
    expect(abuse.uploadRefusal('anna')).toBe('daily');                    // same account, other spelling
    expect(abuse.uploadRefusal('Ben')).toBeNull();
  });

  it('forgets uploads older than a day', () => {
    vi.stubEnv('UPLOAD_DAILY_LIMIT', '1');
    abuse.recordUpload('Anna', 'h1', 'A.jpg', 'Q1');
    sqlite.prepare('UPDATE uploads SET at = ?').run(Date.now() - 25 * 3600_000);
    expect(abuse.uploadRefusal('Anna')).toBeNull();
  });

  it('has a daily ceiling for the whole service', () => {
    vi.stubEnv('UPLOAD_DAILY_LIMIT_GLOBAL', '2');
    abuse.recordUpload('Anna', 'h1', 'A.jpg', 'Q1'); abuse.recordUpload('Ben', 'h2', 'B.jpg', 'Q2');
    expect(abuse.uploadRefusal('Cleo')).toBe('global');
  });

  it('a limit of 0 switches uploads off, a garbage value falls back to the default', () => {
    vi.stubEnv('UPLOAD_DAILY_LIMIT', '0');
    expect(abuse.uploadRefusal('Anna')).toBe('daily');
    vi.stubEnv('UPLOAD_DAILY_LIMIT', 'lots');
    expect(abuse.dailyLimitPerUser()).toBe(40);
  });

  it('blocks listed accounts whatever their spelling', () => {
    vi.stubEnv('BLOCKED_USERS', ' Bad_User , other ');
    expect(abuse.isBlocked('bad user')).toBe(true);
    expect(abuse.isBlocked('Other')).toBe(true);
    expect(abuse.isBlocked('Anna')).toBe(false);
    expect(abuse.uploadRefusal('Bad User')).toBe('blocked');
  });

  it('recognises the same photo by its content', () => {
    const h = abuse.photoHash(new Uint8Array([1, 2, 3]));
    expect(abuse.alreadyUploaded(h)).toBe(false);
    abuse.recordUpload('Anna', h, 'A.jpg', 'Q1');
    expect(abuse.alreadyUploaded(abuse.photoHash(new Uint8Array([1, 2, 3])))).toBe(true);
    expect(abuse.alreadyUploaded(abuse.photoHash(new Uint8Array([1, 2, 4])))).toBe(false);
  });
});
