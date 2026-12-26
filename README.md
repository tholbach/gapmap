# GapMap

A mobile-first web app that shows Wikidata items without a photo on a map, and guides you from the map to
Wikimedia Commons and back to Wikidata. Organisers can save **campaigns** (a Wikidata query with a start point)
and share them at an address that reads like a sentence: `/of/monuments-in-castilla-y-leon`, `/in/segovia-cemeteries` or `/c/<name>` (the organizer picks the opening word; the other two lead there).

Status: early development. Browsing, campaigns, the photo flow (location check, privacy cleaning, categories)
and the translations (English, Spanish, German) work. **Uploading to Commons works against Test Commons
only** (set `WM_ACCESS_TOKEN` for your own account, see `.env.example`; `WIKI_TARGET=test` is the default). After an upload the photo can also be set as the
Wikidata item's image (only if the item has none).

## Plan

See [ROADMAP.md](ROADMAP.md) for the plan and the "Wiki-friendliness checklist" of community rules we follow.

## Run it locally

Needs Node.js 22.13 or newer (it uses the built-in `node:sqlite`).

```
npm install
cp .env.example .env     # fill in the values, see the comments in the file
npm run dev              # web on http://localhost:5173, API on http://localhost:8787
```

Login uses a Wikimedia OAuth 2.0 client (authorization code flow, see `.env.example`). Everything except creating
campaigns works without logging in.

`npm run build` type-checks and builds the frontend into `dist/`. `npm start` serves the API and, if `dist/`
exists, the built frontend.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Web (port 5173) and API (port 8787) with live reload. |
| `npm run dev:phone` | The same, reachable from other devices on your network (to try it on a phone). |
| `npm run typecheck` | TypeScript check of the app, the server and the tests. |
| `npm test` | Unit and API tests (Vitest), about a second. |
| `npm run test:e2e` | Browser tests (Playwright) on a phone-sized and a desktop-sized window. They start their own servers and database and mock every outside service, so they work offline. First time: `npx playwright install chromium`. |
| `npm run build` | Type check plus production build into `dist/`. |
| `npm start` | Serve the API and the built frontend. |

See [DEPLOY.md](DEPLOY.md) for running it on a server.

## Tests

- `tests/unit`: the shared logic (translations, query checks, the guided builder, image credits, place search, Wikidata
  queries, the privacy cleaning of photos) and the HTTP API against a temporary database. They include checks that
  private maps are invisible to everyone but their owner and that no identifying metadata survives the photo cleaning.
- `tests/e2e`: the real app in a real browser: first run, explore map, nearest gap, credits on Commons images, the
  photo flow, place search, languages, list pages, private maps and the delete confirmation.

## Security

GapMap is meant to be used by many people, so security is part of the design: server-side sessions that can be revoked,
CSRF and flood protection, a strict Content Security Policy, escaped output, limits on everything a visitor can send,
and a hardened container. Each protection has automated tests, including attacks run in a real browser against a
production-like server. Details, known limits and the incident checklist are in [SECURITY.md](SECURITY.md);
running it safely is in [DEPLOY.md](DEPLOY.md).

## Good citizenship towards Wikimedia

- The server identifies itself with a descriptive User-Agent. Set `CONTACT_URL` in `.env`.
- Browser requests to Wikimedia APIs send `Api-User-Agent`.
- Campaign results are cached on the server, rate limits (`429`, `Retry-After`) are honoured.
- Photos are cleaned of identifying metadata on the device before any upload (serial numbers, owner names, software). Date and time of the shot, plain camera settings such as model, lens, focal length and exposure, and the camera position are kept on purpose; the position can be unticked for each photo.
- Every file page gets the hidden category "Uploaded with GapMap", so the community can review what the tool produces.

## Privacy

GapMap has no ads, no third-party analytics and no tracking scripts. The server only counts how often the app is opened, as daily totals without addresses or identifiers. Your location stays on your device. See the in-app
"About and privacy" page (`/about`) for details.

## Credits

Inspired by [WikiShootMe](https://wikishootme.toolforge.org/) by Magnus Manske. Map data © OpenStreetMap
contributors, tiles by OpenFreeMap and OpenMapTiles, place search by Photon (Komoot, OpenStreetMap data). Item data from Wikidata (CC0). Built on MapLibre GL JS,
Hono, sparqljs and exifr. Typeface: Plus Jakarta Sans (SIL Open Font Licence 1.1), self-hosted via
`@fontsource-variable/plus-jakarta-sans`, so no request goes to a font provider.

## Licence

[MIT](LICENSE). The software is provided "as is", without warranty. Photos uploaded through GapMap are published
on Wikimedia Commons under the licence their author chooses.
