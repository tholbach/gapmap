// Must be the first import of the server: ES module imports run before the importing file's own code,
// so .env has to be loaded in a module of its own for auth.ts to see SESSION_SECRET and BASE_URL.
import { existsSync } from 'node:fs';
// GAPMAP_SKIP_DOTENV keeps the end-to-end tests independent of a developer's personal .env.
if (!process.env.GAPMAP_SKIP_DOTENV && existsSync('.env')) process.loadEnvFile('.env');
