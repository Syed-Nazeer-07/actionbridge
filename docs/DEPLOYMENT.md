# Deployment and operations

ActionBridge is three processes, a web app, an API and a worker, backed by PostgreSQL and Redis.

## Docker Compose

```bash
cp .env.example .env
node -e "console.log('1:' + require('node:crypto').randomBytes(32).toString('hex'))"
```

Put the printed value in `ENCRYPTION_MASTER_KEYS`, then:

```bash
docker compose up -d --build
```

The API container applies database migrations on startup. The web app is on port 3000 and the API on port 4000. Compose does not forward the Google account sign-in variables.

## Local development without Docker

Uses the embedded PGlite database and an in-memory queue. In `.env`, set `QUEUE_DRIVER=memory` and `DATABASE_URL=pglite://./data/actionbridge-pg`, then:

```bash
npm ci
npm run build
node --env-file=.env apps/api/dist/index.js
```

In a second terminal run `npm run dev:web`. Do not start a separate worker against the embedded database.

## Hosted setup

The web app runs on Vercel, the API and worker on one Render web service (`node scripts/start-hosted.mjs`), and the database on Supabase PostgreSQL.

**Web (Vercel).** Set `API_INTERNAL_URL` to the API's origin at build time. The app proxies `/api/*`, `/mcp*`, `/oauth/*` and `/.well-known/*` to it.

**API and worker (Render).** Build with `npm run build:backend`. Required variables:

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | Supabase session pooler connection (port 5432) |
| `REDIS_URL` | Redis connection |
| `ENCRYPTION_MASTER_KEYS` | `version:64-hex-characters` |
| `APP_BASE_URL` | Public web origin |
| `API_BASE_URL` | Public API origin |

The launcher verifies TLS against the Supabase root certificate in `scripts/certs/`, uses a private schema with no Data API access, and refuses to start on a missing secret or an incomplete schema.

### Database migrations

Hosted startup checks the migration ledger and never changes the schema. Before deploying a version that adds a file to `packages/db/drizzle/`, run its statements against the private schema and record its file name in `_actionbridge_migrations`, in one transaction.

### Changing the web address

Add the domain in Vercel, then set `APP_BASE_URL` to it. List any old address in `CORS_ORIGIN` while it remains in use, and register the new callback URL with each OAuth provider.

## Optional features

| Feature | Configuration |
| --- | --- |
| Google account sign-in | A Google OAuth web client with `openid`, `email` and `profile` scopes. Set `GOOGLE_SIGNIN_CLIENT_ID`, `GOOGLE_SIGNIN_CLIENT_SECRET` and `GOOGLE_SIGNIN_REDIRECT_URI` (`<web origin>/api/auth/google/callback`) |
| Password reset and email confirmation | `EMAIL_FROM` with `RESEND_API_KEY` or `BREVO_API_KEY`. Sending to other people normally needs a verified domain |
| App connections | See [app setup](PROVIDERS_OAUTH_SETUP.md) |

Resetting a password revokes every session and client token. If the address was never confirmed, it also pauses that account's automations and turns off its approval notices.

Approval notices are set per account under **Settings** and use that account's connected Telegram bot or Slack workspace.

## Health and monitoring

| Endpoint | Reports |
| --- | --- |
| `GET /health` | API, database, queue and worker status, revision and catalogue counts. Returns `503` while degraded |
| `GET /ready` | `503` when PostgreSQL is unreachable |
| `GET /ready/automation` | A live worker with recent scheduler and dispatcher activity |
| `GET /metrics` | HTTP counters and gauges for tool and workflow outcomes, across all accounts. Needs `METRICS_TOKEN` (below) |

`/metrics` returns `404` on a hosted server until you set `METRICS_TOKEN` on the API to a long random value, and then only to requests with `Authorization: Bearer <token>`. Without a token it is open only when `NODE_ENV` is `development` or `test`.

The API may listen before the worker sends its first heartbeat. Check worker readiness separately. Confirm the web deployment and backend commit match, then run the release checks against both origins.

```bash
npm run build:backend
node scripts/check-live.mjs <commit-sha>
```

The script's addresses are set at the top of the file.

## Operations

**Sleeping hosts.** A free Render service sleeps when idle, delaying requests and scheduled runs. A free Supabase project can also pause. Neither comes with an uptime guarantee.

**Cleanup.** The worker removes expired sessions, OAuth states and replay records shortly after start and then daily. It also permanently deletes activity records and approvals older than `ACTIVITY_RETENTION_DAYS` (default 90; `0` keeps them). Set `RETENTION_CLEANUP=off` to run `scripts/retention.mjs` by hand; without `--apply` it only counts.

**Backup and restore.** Take encrypted PostgreSQL custom-format backups and keep the matching encryption key versions separately. Restore into an isolated database with workers stopped and a fresh Redis namespace.

**Key rotation.** Add a new version to `ENCRYPTION_MASTER_KEYS`, set `ENCRYPTION_ACTIVE_KEY_VERSION`, run `rotateEncryptedConnections` and `rotateEncryptedGitHubWebhooks` from `@actionbridge/db`, verify, then remove the old version.
