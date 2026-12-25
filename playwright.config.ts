import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests: the real app (built from source by Vite) and the real API, running on their own ports with a
 * throwaway database. Every outside service (map tiles, Wikidata, Commons, Photon) is mocked in tests/e2e/mocks.ts,
 * so the suite works offline and never touches real Wikimedia servers.
 */
const API_PORT = 8788;
const WEB_PORT = 5174;
const SECURE_PORT = 8789;      // the production-like server: built files, Content Security Policy, real headers

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 45_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,           // the tests share one throwaway database
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: `http://localhost:${WEB_PORT}`, trace: 'retain-on-failure', screenshot: 'only-on-failure', locale: 'en-GB' },
  projects: [
    { name: 'phone', testIgnore: /security\.spec\.ts/, use: { ...devices['Pixel 7'] } },
    { name: 'desktop', testIgnore: /security\.spec\.ts/, use: { viewport: { width: 1280, height: 800 } } },
    // Attacks and policy checks against the production-like server.
    { name: 'security', testMatch: /security\.spec\.ts/, use: { ...devices['Pixel 7'], baseURL: `http://localhost:${SECURE_PORT}` } },
  ],
  webServer: [
    {
      // a fresh database for every run (deleted before the server opens it)
      command: `node -e "require('fs').rmSync('.e2e',{recursive:true,force:true})" && npx tsx server/index.ts`,
      url: `http://localhost:${API_PORT}/api/me`,
      reuseExistingServer: false,
      env: { PORT: String(API_PORT), GAPMAP_DB: '.e2e/gapmap.db', GAPMAP_SKIP_DOTENV: '1', SESSION_SECRET: 'e2e-secret', DEV_LOGIN: '1', ADMIN_USERS: 'e2e-admin', RATE_LIMIT_SCALE: '100', GAPMAP_QUIET_LOG: '1', CONTACT_URL: 'https://example.org/gapmap-contact', BASE_URL: `http://localhost:${WEB_PORT}` },
    },
    {
      // built like production, served by the API process itself (which adds the Content Security Policy and the other headers)
      command: `npx vite build --mode e2e --outDir dist-e2e --emptyOutDir && node -e "require('fs').rmSync('.e2e-secure',{recursive:true,force:true})" && npx tsx server/index.ts`,
      url: `http://localhost:${SECURE_PORT}/api/me`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: { GAPMAP_DIST: 'dist-e2e', PORT: String(SECURE_PORT), GAPMAP_DB: '.e2e-secure/gapmap.db', GAPMAP_SKIP_DOTENV: '1', SESSION_SECRET: 'e2e-secure-secret-long-enough-123', DEV_LOGIN: '1', RATE_LIMIT_SCALE: '100', GAPMAP_QUIET_LOG: '1', CONTACT_URL: 'https://example.org/gapmap-contact', BASE_URL: `http://localhost:${SECURE_PORT}` },
    },
    {
      command: `npx vite --port ${WEB_PORT} --strictPort`,
      url: `http://localhost:${WEB_PORT}`,
      reuseExistingServer: false,
      env: { API_PORT: String(API_PORT) },
    },
  ],
});
