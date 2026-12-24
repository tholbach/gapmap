# Deploying GapMap

GapMap is one Node process (the API, which also serves the built frontend) plus one SQLite file. This guide
uses Docker; it was tested by building the image and running it with production settings.

## What you need

- A machine with Docker (or Podman) and a domain name.
- HTTPS in front of it. Browsers only allow GPS on secure pages, and the Wikimedia login needs a fixed public address.
- A Wikimedia OAuth 2.0 client, registered as a normal (not owner-only) client with the authorization code flow,
  with the callback address `https://YOUR-DOMAIN/api/auth/callback`.

## Settings (environment variables)

| Name | Needed | What it is |
|---|---|---|
| `SESSION_SECRET` | yes | Long random value that signs login cookies: `openssl rand -base64 32`. In production the server refuses to start without it. |
| `BASE_URL` | yes | The public address, for example `https://gapmap.example.org`. Must match the OAuth callback. In production it must be https: the server refuses to start otherwise. |
| `WM_CLIENT_ID` | for login | From the OAuth registration. |
| `WM_CLIENT_SECRET` | if the client is confidential | Leave empty for a non-confidential client. |
| `CHANGE_TAG` | no | Change tag for every edit (e.g. `GapMap`, or `GapMap {version}` for `GapMap 3.0`). Define it on Commons and Wikidata first (Special:Tags). Edits still work without it if a wiki rejects it. |
| `TOKEN_KEY` | for uploads | 32 random bytes (`openssl rand -base64 32`). Encrypts each person's Wikimedia access in the database. Without it, uploads are off. Back it up separately from the database. |
| `CONTACT_URL` | yes, before going public | A page about the tool or a contact page. Sent to Wikimedia in the User-Agent (their policy) and shown on the About page. |
| `SOURCE_URL` | recommended | Link to the public source code, shown on the About page. |
| `TRUST_PROXY` | behind a proxy | Number of reverse proxies in front of GapMap (1 for one Caddy or nginx, 2 for a CDN plus a proxy). Without it every visitor looks like the proxy, and the rate limits would hit everybody at once. Never set it when GapMap is reachable directly: the visitor could then forge their address. |
| `ALLOWED_HOSTS` | no | Extra host names GapMap may answer to (comma separated). The host in `BASE_URL` and `localhost` always work. |
| `HOST` | no | Interface to listen on. Default `127.0.0.1` (this computer only). The Docker image uses `0.0.0.0`; the compose file still publishes the port on `127.0.0.1` only. |
| `PORT` | no | Default 8787. |
| `GAPMAP_DB` | no | Database file. The image uses `/data/gapmap.db` (a volume). |
| `DEV_LOGIN` | **never** | Local development stand-in for the login. Leave unset on a server. It is ignored when `NODE_ENV=production`. |

## Steps

```
git clone <your repository> gapmap && cd gapmap
cp .env.example .env            # fill in the values above (keep this file private)
docker compose up -d --build
```

The container listens on `127.0.0.1:8787` only. Put a reverse proxy with HTTPS in front of it. With Caddy that is:

```
gapmap.example.org {
    encode gzip
    reverse_proxy 127.0.0.1:8787
}
```

Check it: `curl https://gapmap.example.org/api/me` should answer `{"user":null,"devLogin":false}`.
`devLogin` must be `false`.

### Behind a proxy that runs in Docker (shared "ingress" network)

When the reverse proxy is itself a container (as on the cloud.holba.ch host), it cannot reach `127.0.0.1` of the machine. Join the
container to the proxy's network instead of publishing a port:

```
docker compose -f docker-compose.yml -f docker-compose.ingress.yml up -d --build
```

The container is then called `gapmap_web` and the proxy's site block is `reverse_proxy gapmap_web:8787`. In `.env` set
`BASE_URL=https://missing.photos`, `TRUST_PROXY=1` (one proxy in front) and `SESSION_SECRET`. Needs Docker Compose 2.24 or newer.
Use the same two `-f` files for updating, stopping and backing up.

## Updating

```
git pull
docker compose up -d --build
```

The database is in the `gapmap-data` volume and is kept.

## Backups

Everything GapMap stores (campaigns, private maps, the Wikidata cache) is in one SQLite file. Stop the container
briefly and copy the volume:

```
docker compose stop
docker run --rm -v gapmap_gapmap-data:/data -v "$PWD":/backup alpine tar czf /backup/gapmap-data-$(date +%F).tgz -C /data .
docker compose start
```

(The volume name starts with the folder name, check it with `docker volume ls`.) Private maps and the usernames
in it are personal data: keep backups private and delete old ones.

## Hardening checklist

The application protects itself (sessions, request checks, rate limits, Content Security Policy, see
[SECURITY.md](SECURITY.md)). The machine around it matters just as much:

- **Only the proxy is public.** Open ports 80 and 443 only. GapMap itself listens on `127.0.0.1` and must never be
  reachable directly from the internet (otherwise `TRUST_PROXY` would be unsafe).
- **`.env` is private**: `chmod 600 .env`, owned by the account that runs Docker, never committed, never in a backup that
  other people can read.
- **Keep the compose hardening.** `read_only`, `cap_drop: ALL`, `no-new-privileges`, memory and process limits are
  already in `docker-compose.yml`. Do not remove them to "make something work": the app needs none of the removed rights.
- **Logs.** Security events (rate limiting, blocked requests, logins) are written to the container log as one JSON line
  each, with the visitor's address for abusive requests. The compose file rotates logs (5 x 10 MB). Keep it that way,
  the About page promises a limited retention time.
- **Updates.** Rebuild at least monthly (`docker compose build --pull`) and whenever Dependabot or `npm audit` reports a
  problem in a package you use.
- **Backups** are copies of personal data (usernames, private maps): store them encrypted and delete old ones.
- **Rate limiting at the proxy** adds a second layer in front of the one inside GapMap, and is the right place to
  block a single abusive address for good (for example with fail2ban or your CDN).
- **Incident**: `docker compose exec gapmap node_modules/.bin/tsx scripts/revoke-sessions.ts --all` ends every login.

## Before you open it to the public

- `CONTACT_URL` and `SOURCE_URL` are set, and the About page shows them.
- The OAuth client is registered and approved, and login works end to end.
- `curl -sI https://YOUR-DOMAIN/` shows `Content-Security-Policy`, `Strict-Transport-Security` and `X-Content-Type-Options`.
- `TRUST_PROXY` is set to the number of proxies, and a test from two different addresses is counted separately (watch the log).
- Read the "Wiki-friendliness checklist" in [ROADMAP.md](ROADMAP.md).

## Limits to know

- One instance only: SQLite is a single file, so do not run several copies against the same volume. Put a CDN in
  front for static files if traffic grows.

## Capacity

Measured on one laptop with the load generator on the same machine (so treat the numbers as rough), one instance
answers per second: about 6,000 small API calls, 3,500 campaign-list requests, 2,600 downloads of a 20,000-place
campaign (150 KB compressed; the answer is cached in memory), 6,000 "has it changed?" checks (HTTP 304), and
2,200 downloads of the main script (pre-compressed at build time). Memory stays below 300 MB. The first load of a
campaign, and its refresh every 30 minutes, go to Wikidata, which is the real limit: popular campaigns are served
from the cache, so a thousand visitors cost Wikidata no more than one.
- Item lists of campaigns are cached on the server for 30 minutes and refreshed from Wikidata in the background.

## Uploads

Uploads go to Test Commons unless `WIKI_TARGET=prod` is set. Keep it on `test` until the OAuth client is approved and the
pilot is agreed with the community. `UPLOADS_ENABLED=0` switches uploads off. `WM_ACCESS_TOKEN` is ignored when
`NODE_ENV=production`, so never rely on it on a server.
