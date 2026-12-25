# Security

## Reporting a vulnerability

Please do not open a public issue for a security problem. Report it privately to the contact address on the
About page of the running service (or, once the repository is on GitHub, with GitHub's "Report a vulnerability"
button). Include what you found and how to reproduce it. You will get an answer within a few days.

## What GapMap protects, and how

GapMap is a public web service with logins, a database and many anonymous visitors. These are the protections in
place. Every one of them has automated tests (`npm test`, `npm run test:e2e`), including attacks run against a
production-like server in a real browser.

**Login and sessions**
- Wikimedia OAuth 2.0 with PKCE and a checked `state`.
- **The Wikimedia access of each person** (access and refresh token, needed to upload in their name) is kept in the database
  (`server/tokens.ts`) only when `TOKEN_KEY` is set. It is encrypted with AES-256-GCM; the key lives in the server's environment,
  never in the database. Every record is bound to its account name as authenticated data, so a copied record is useless for another
  account. Tokens are never sent to the browser, never logged and never part of an error. They are renewed shortly before they
  expire (renewals share one request, because Wikimedia replaces the refresh token each time), deleted when the last login of the
  person ends (logout, expiry, revocation by `npm run admin:revoke`), and deleted when Wikimedia refuses a renewal.
  Without a valid `TOKEN_KEY` people can log in, but uploads stay off. Losing or changing the key makes stored records unreadable:
  people simply log in again. Granting is limited to what the OAuth client was approved for.
- A login is a random 256-bit code in a cookie. The server keeps only its SHA-256 hash, so a leaked database does not
  leak working logins. Sessions last at most 30 days, end after 14 idle days, can be ended by the user (log out) or
  by the operator (`npm run admin:revoke`), and at most 10 exist per person.
- Cookies are `HttpOnly` and `SameSite=Lax`, and `Secure` with the `__Host-` prefix on https.
- A new session is created at every login (no session fixation).

**Requests**
- Cross-site request forgery: state-changing requests must come from our own pages (`Sec-Fetch-Site` / `Origin`) and
  carry JSON.
- Rate limits per address, per account and per expensive action (per minute: 600 reads, 60 writes, 20 logins,
  10 Wikidata-starting actions). Behind a proxy the visitor address comes from `X-Forwarded-For` only when
  `TRUST_PROXY` says so, counted from the right, so it cannot be forged.
- Request bodies are limited to 64 KB. Slow-connection timeouts are set. In production only the site's own host name
  is answered.
- Every database query is parameterised. Errors show the visitor a plain message, never internals.

**Browser**
- A strict Content Security Policy: only our own scripts, no inline code, no `eval`, no framing, and connections only
  to the few services GapMap uses (the list is in `server/security.ts`). Plus `nosniff`, `X-Frame-Options`, a
  referrer policy, HSTS on https, and `no-store` on every API answer.
- All text from users and third parties is escaped before it is shown. Links from outside data must be http(s).
- Photos are cleaned of identifying metadata on the device before anything is sent anywhere (only an allow-list of plain camera settings, the date and time of the shot and the orientation is written back, each value re-checked), and size limits protect
  the phone's memory.

**Wikidata queries**
- Campaign queries must be a single `SELECT` with a `LIMIT`. They may not use `SERVICE` (except Wikibase services)
  or `FROM`, and every person can have at most 25 public campaigns.

**Development conveniences cannot leak into production**
- The "dev login" (log in as a made-up user before Wikimedia OAuth is set up) needs `DEV_LOGIN=1`, is ignored when
  `NODE_ENV=production`, works only for requests from the same computer, and is refused when the request came through
  a development web server that was reached from the network (checked with forged headers in tests).
- The test hook on `window.__gapmap` exists only in development and in the special `e2e` build, never in `npm run build`.

**Supply chain**
- Dependencies are pinned by `package-lock.json`, checked by `npm audit` in CI and watched by Dependabot.
- The container runs as an unprivileged user without extra capabilities (see `docker-compose.yml`).

## Known limits

- SQLite means one server instance. There is no web application firewall: put the service behind a reverse proxy or
  CDN with its own rate limiting if you expect large traffic or targeted attacks.
- The rate limiter keeps its counters in memory, so it resets when the process restarts.
- Photon, OpenFreeMap and Wikimedia are third parties: they see the visitor's address when the browser contacts them
  (see the About page). The Content Security Policy limits the browser to exactly these hosts.
- The software has been tested by its authors only. For a large public launch, an independent review is worthwhile.

## Photo upload (built, development stage)

The browser sends the photo to GapMap (`POST /api/upload`, multipart), and the server uploads it to Commons with the
user's own account. How it is kept safe:
- The route needs a login and a custom header (`X-GapMap-Upload: 1`) plus a multipart body, which a forged cross-site form cannot send.
- Upload limits per account (20 per hour) and per address (40 per hour), a size cap, and a separate body limit for this route only.
- The server checks the file is a JPEG and cleans it again (it never trusts the browser's cleaning). The camera position
  is written only when the photographer keeps the (ticked by default) box for it, only from the position given in the
  upload form, and only after it passed validation. The server never reads coordinates from the file itself.
- All text for the file page is validated and escaped on the server. Descriptions come as one text per language (at most 6, each language once); the language code must be on a fixed list (`core/languages.ts`), so no text can end up in a made-up or injected template. The author is always the logged-in account.
- Commons warnings (name taken, duplicate, deleted before) are never overridden; the user sees a clear message.
- `WIKI_TARGET` defaults to `test`: uploads go to test-commons.wikimedia.org. Real Commons needs `WIKI_TARGET=prod`.
- `UPLOADS_ENABLED=0` switches the feature off without a redeploy of code.
- Misuse protection (`server/abuse.ts`): besides the in-memory burst limits, a small ledger in the database (account, time, Commons
  file name, item, SHA-256 of the photo; never the photo) enforces a daily limit per account (`UPLOAD_DAILY_LIMIT`, default 40) and
  for the whole service (`UPLOAD_DAILY_LIMIT_GLOBAL`, default 600), and refuses a photo that was already uploaded through GapMap.
  Only finished uploads count, so a failed try does not use up the allowance. `BLOCKED_USERS` blocks accounts from uploads,
  setting images, creating campaigns and maps. Ledger entries older than 400 days are deleted. All refusals are logged as `upload_refused`.
- Admin area (`/admin`, operators named in `ADMIN_USERS`): every `/api/admin/*` route checks the logged-in account on the server and answers
  like a missing page to everybody else; the menu entry exists only for operators. It shows usage per day (accounts active that day, campaign
  opens without any account or address), the upload and link ledgers (CSV export, cells that start with a formula character are neutralised),
  and lets an operator block or unblock an account (stored in the database, on top of `BLOCKED_USERS`; an operator cannot be blocked). Blocking
  and exports are logged (`admin_block`, `admin_export`). Rows older than 400 days are deleted. No addresses or positions are stored.
- Change tag (`CHANGE_TAG`, off by default): every edit GapMap makes (uploads, image links) can carry a tag such as `GapMap`, so edits can be
  found, counted and patrolled in Recent changes on Commons and Wikidata, and mass-reverted if an account is abused. The tag has to be
  defined on each wiki first (Special:Tags, by an administrator). If a wiki rejects it, the edit goes through without it and the log shows
  `change_tag_rejected`. MediaWiki also tags every OAuth edit with the client's id on its own.
- Development token (`WM_ACCESS_TOKEN`): only used outside production, only for the account that owns it, never printed or logged.
- The Wikidata step (`POST /api/item-image`) only adds an image when the item has none (it never overwrites), only for a file that
  the same account uploaded, and checks the item with the item's latest revision to avoid edit conflicts.
- Edit summaries name the tool (`Uploaded with GapMap`) and link its wiki page or public https address, never a local address.
- Photos are not stored on the GapMap server. Tokens and file contents never go into logs.

Still to do before real use: add the "depicts" structured data claim, and consider rotating `TOKEN_KEY` on a schedule
(a new key means everybody logs in once more).

## If something goes wrong

1. End all logins: `npm run admin:revoke -- --all` (Docker: `docker compose exec gapmap node_modules/.bin/tsx scripts/revoke-sessions.ts --all`).
2. Rotate `SESSION_SECRET` and the OAuth client secret, then restart.
3. Restore the database from a backup if data was changed, and review the logs (security events are one JSON line each).
4. Tell the affected users.
