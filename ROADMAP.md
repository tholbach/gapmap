# GapMap roadmap

Goal: help people find Wikidata items that lack photos, take the photo, and get it onto Commons and Wikidata with as few steps as possible.

Three kinds of users shape the order of work:

- **Organizers** run campaigns (a SPARQL query, a start point, which photo statements count) and share one link.
- **Single users** open the map, find something nearby, take a photo.
- **Non-technical users** (later) should never see SPARQL, Q-numbers or error codes. They pick things on a map.

## Status (v0.1, local only)

Done: explore map, clustered pins, campaigns at `/c/<slug>`, `/of/<slug>` or `/in/<slug>` (chosen per campaign), campaign editor with query test, start point, choice of photo statements, Wikimedia login, per-owner editing, fast loading (split queries plus `runFirst` hint), clear timeout message.

Known gaps: no upload, no cache, login only works with a normal (non-owner-only) OAuth client, no deployment, no PWA.

## Phase 1: Make campaigns reliable (serve campaigns)

Status: items 1 to 4 and 6 are built (item 5 waits for upload in Phase 2). Not yet done: a scheduled background refresh (data refreshes lazily when a campaign is opened and older than 30 minutes), and a visible "stale" marker beyond the freshness text.

Without this, nothing else is worth building. Campaigns must load fast and never show raw errors.

1. Run campaign queries on the server with a proper User-Agent, a timeout and rate limits.
2. Cache results in SQLite and refresh on a schedule (15 to 60 minutes) plus a manual refresh. Serve the last good result if a refresh fails and mark the campaign as stale.
3. Test on save: a campaign is published only if its query finishes in time, returns at least one item and stays under the size cap. Show "N items, tested X ago" in the editor.
4. Light query validation: one SELECT, no `SERVICE` or updates, balanced braces, LIMIT required and clamped, warn on more than one transitive path.
5. Mark an item done locally right after an upload, so cache lag does not confuse users. (Built: this device shows the place as done for two days, only for real uploads, not test uploads.)
6. Batch label lookup on the server (50 per request) and store labels with the cache.

Exit criteria: a campaign with a few thousand items opens in under 2 seconds, and a broken query is caught before it is shared.

## Phase 2: The core loop (single users)

The photo flow is the reason the app exists.

1. Store the OAuth access token server-side (encrypted) and add the grants: upload new files, edit existing pages.
2. Upload to Commons from the pin sheet: camera or file picker, licence choice, description prefilled from the item.
3. Structured data on every upload: depicts, coordinates, Wikidata item (see "Next features"). Categories: suggestion engine and picker are built (item category, nearby photos, place, campaign fixed categories, redirect and parent/child checks, `{{Uncategorized}}` fallback). Still to do: write them into the file page at upload time.
4. Set the matching Wikidata statement (P18 or the chosen one) if it is empty. Never overwrite an existing value.
5. Show existing Commons photos of the item first, with "use this one" and a duplicate warning.
6. Upload queue that survives a bad connection (retry, resume).
7. PWA basics: manifest, installable, offline shell.

Exit criteria: from tapping a pin to a live Commons file with structured data and the Wikidata link in under a minute on a phone.

## Next features (decided, not built yet)

1. **Depicts on every upload.** Write the structured data statement "depicts" (P180) with the item the photo was taken for, so the file
   is tied to the Wikidata item on Commons as well. Needs the `editpage` grant (already held) and a check that Commons accepts it right
   after the upload (structured data is written as a second edit on the new file). Missing structured data is otherwise fixed by bots,
   so this is an improvement, not a blocker. Related Wikimedia tickets to follow: T327009 and T364237 (depicts via Upload Wizard URL).
2. **Add a new item.** Today GapMap only shows items that already exist in Wikidata. Let a person add a place that is missing:
   pick a spot on the map, give a name and what it is, and create the Wikidata item (label, description, instance of, coordinates),
   then upload the photo for it. Open questions: notability rules on Wikidata (the tool should warn and only offer sensible classes
   such as buildings, monuments or cemeteries), duplicate check against items nearby before creating, a limit per account per day
   (the misuse ledger in `server/abuse.ts` is ready for it), and the extra OAuth grant for creating items.
   Also covers places that have no coordinates (shown in a list instead of on the map).

## Phase 3: Deploy and open it up

1. Choose hosting (own server or Toolforge). Keep the server in `server/` and the static build in `dist/`.
2. Production OAuth client (separate from dev), public repo link in the description, and request approval so other users can log in. Approval takes days, so start early.
3. Production config: required `SESSION_SECRET`, HTTPS, secure cookies, backups of the SQLite file.
4. About page and README credit: "Inspired by WikiShootMe by Magnus Manske". Contact Magnus before launch.
5. Basic abuse controls: per-user campaign limits, rate limits on the API, report button for a campaign.
6. Privacy: location stays on the device, no tracking of where users go.

## Tracking (idea to build later)

Wanted: a good way to see how the tool is used and how good the results are. Ideas to keep in mind:
- A hidden Commons tracking category (for example "Files uploaded with GapMap") on every upload, so the community can review the tool's output. Needs an explanation page on Commons.
- Per campaign: uploads per day, items closed, share of uploads that kept their categories, share later deleted or re-categorized (quality signal).
- Privacy first: aggregate counts only, no location trails, nothing that identifies contributors beyond what Commons already shows publicly.

## Phase 4: Make it fun

1. Progress per campaign ("212 of 540 done"), already started with the progress bar.
2. Personal map of what you have filled in, streaks, small badges.
3. Leaderboards that weight quality (accepted photos), not volume.
4. Regional "gaps closed" stats and a short feed of recent contributions.

## Phase 5: Non-technical users (the map-first experience)

1. (Done: kinds + searched area; drawing an area on the map and optional filters still open) Guided campaign builder: pick a class (for example cemetery), an area drawn or searched on the map, optional filters. GapMap writes the SPARQL. Raw SPARQL stays as "advanced".
2. Pick the photo type in plain words (daytime, night, aerial, interior) instead of property IDs.
3. Better first run: onboarding in 3 screens, plain-language errors, translations (start with Spanish, English, German).
4. Accessibility: large touch targets, contrast, screen reader labels.
5. Better map: cluster tuning for dense cities, a "needs a better photo" marker for low-quality images, directions to the pin.
6. Field data fixes: report "wrong coordinates", "this building is gone", "private land", and push the fix to Wikidata.

## Campaign presentation (done)

- [x] Cover photo from Commons (search, paste a name or link), checked on save, credited wherever it is shown.
- [x] Campaign cards with banners, a welcome card per campaign (cover, description, progress, "Nearest gap"), link previews with title, description and cover.

## Phase 6: Later

- Route planning for a dozen targets.
- Batch matching of a folder of photos by EXIF GPS (desktop).
- Native wrapper (Capacitor) only if offline areas or background alerts are in demand.
- Ranking gaps by pageviews, sitelinks and heritage status.
- QLever as an alternative query backend if Wikidata stays slow.

## Project hygiene

- [x] Unit and API tests (Vitest), browser tests (Playwright, offline, phone and desktop), CI workflow for GitHub.
- [x] Dockerfile, compose example and deployment notes (DEPLOY.md), tested by building and running the image.
- [x] Dead translation keys removed, translations kept consistent by a test.
- [ ] Create the GitHub repository, push, and watch the first CI run (the workflow has not run on GitHub yet).
- [ ] Real-device test on Android (camera, GPS, the Wikimedia login over USB).

## Security

- [x] Server-side sessions (hashed, expiring, revocable), CSRF checks, rate limits, size limits, Host check, `__Host-` cookies, HSTS.
- [x] Strict Content Security Policy (no inline code or eval), checked in a real browser together with stored-XSS attacks.
- [x] Escaped output everywhere, link schemes checked, photo size and pixel limits, `FROM` blocked in queries, campaign cap per user.
- [x] Hardened container (read-only, no capabilities, limits), `npm audit` and Dependabot, CodeQL workflow, SECURITY.md, incident command.
- [x] Load tested: popular campaign lists are cached and pre-compressed.
- [ ] Independent security review or penetration test before a large public launch.
- [x] Upload step: OAuth token stored encrypted per account (TOKEN_KEY), per-account upload limits, server-side file checks (see SECURITY.md).
- [ ] Rate limiting and blocking at the reverse proxy or CDN in front of the real deployment.

## Wiki-friendliness checklist

Rules from the Wikimedia and Wikitech communities, and where GapMap stands.

**Technical etiquette**
- [x] Server sends a descriptive User-Agent with contact info (`CONTACT_URL` in `.env`; a warning is logged until it is set).
- [x] Browser requests to Wikimedia carry `Api-User-Agent`.
- [x] Honor 429 and `Retry-After`, cache on the server, cancel stale requests, load padded areas in Explore.
- [ ] Set `CONTACT_URL` and `SOURCE_URL` before going public.
- [ ] OAuth: request only the scopes needed (upload, edit), publish the consumer description and privacy policy, expect approval lead time.

**Commons**
- [x] Own-work declaration, free licences only, duplicate check, categories (never silently uncategorised).
- [x] Every Commons image we show carries its credit (author, licence, link to the file page).
- [ ] Notice about freedom of panorama (artworks, building interiors differ by country) and about identifiable people.
- [ ] Descriptive, unique file names; standard Information fields (description, date, source, author).
- [ ] Edit summary "Uploaded with GapMap" with a link to the tool page.
- [ ] Keep it one user-approved upload per action (Commons batch upload rules). Any offline queue must stay user-approved.

**Wikidata**
- [ ] Write an image statement only if it is empty, never overwrite, use the right property, one best image, edit summary naming the tool, clear messages for protected items and conflicts.

**Privacy and hosting**
- [x] About and privacy page (what is stored, where data goes, credits, contact).
- [x] Metadata stripped on the device, location stays on the device unless the user opts in.
- [x] Place search uses Photon (third party, fair use): debounced, cancelled when superseded, cached, mentioned on the privacy page. Photon rate-limits heavy use, consider self-hosting or a paid plan for a big launch.
- [ ] Decide on the basemap. OpenFreeMap sees visitor IPs. On Toolforge, check the Cloud Services rules first (open source licence, privacy statement, third-party resources).
- [x] Licence chosen: MIT (see LICENSE).
- [ ] Publish the source (public repository) and set `SOURCE_URL`.

**Community**
- [ ] Talk to Magnus Manske before launch.
- [ ] Tool page on Meta, Toolhub entry, listing on the Commons and Wikidata tool lists.
- [ ] Announce on the Commons Village Pump and Wikidata Project Chat, start with a small pilot campaign.
- [ ] Do not use Wikimedia logos or confusingly official names. Provide a feedback channel.

## Risks to watch

- **Wikidata Query Service limits:** 60 second timeout, rate limits. Phase 1 reduces this risk, QLever is the fallback.
- **OAuth approval time:** needs lead time before launch.
- **Photo quality and licensing:** wrong licence or duplicates damage trust. Phase 2 must have clear licence choices and duplicate warnings.
- **Safe editing of Wikidata:** write only when the target statement is empty, and keep an undo path.
