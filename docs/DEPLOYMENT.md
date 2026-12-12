# Deployment & Operations Guide

## 1. Docker Compose (Full Stack)

Create `.env` from `.env.example` and generate a strong 32-byte key:

```bash
node -e "console.log('ENCRYPTION_MASTER_KEYS=1:' + require('crypto').randomBytes(32).toString('hex'))"
```

Launch PostgreSQL 16, Redis 7, API, Worker, and Next.js Web:

```bash
docker compose up -d --build
```

The `api` container automatically applies PostgreSQL migrations (`npm run db:migrate`) on startup.

## 2. Split Deployment (Vercel Web + Persistent API/Worker)

- **Web (`apps/web`):** Deploy to Vercel or any Node/Edge host with `API_INTERNAL_URL=https://api.your-domain.com` set at build time so `next.config.ts` rewrites proxy `/api/*`, `/mcp*`, `/oauth/*`, and `/.well-known/*` cleanly.
- **API & Worker (`apps/api`, `apps/worker`):** Deploy on a persistent container host (Fly.io, Render, Railway, ECS, or VPS) connected to managed PostgreSQL 16 and Redis 7. Persistent connections are required for BullMQ cron scheduling and SSE streams.

## 3. Encryption Key Rotation

ActionBridge supports zero-downtime keyring rotation:

1. Add the new version to `ENCRYPTION_MASTER_KEYS="1:<oldHex>,2:<newHex>"` and set `ENCRYPTION_ACTIVE_KEY_VERSION=2`.
2. Run `rotateEncryptedConnections(db, keyring)` from `@actionbridge/db` to re-encrypt existing `provider_connections` rows to `v2`.
3. Once verified, remove key version `1` from `ENCRYPTION_MASTER_KEYS`.

## 4. Monitoring & Health Endpoints

- `GET /health` — Live PostgreSQL & Redis connectivity + latencies + MCP SDK version + registered provider/tool count.
- `GET /ready` — Readiness probe (returns `503` if PostgreSQL is unreachable).
- `GET /metrics` — Prometheus text counters (`actionbridge_http_requests_total`, `actionbridge_tool_executions_total`, `actionbridge_workflow_runs_total`).

## Durable workflow dispatch

In Redis mode the API and scheduler persist run rows, and the worker polls queued/retrying records every five seconds and submits stable BullMQ job IDs. Redis outages leave recoverable records in PostgreSQL; API requests never fall back to synchronous provider execution. A worker is required. Runs already marked running are deliberately not replayed automatically: inspect provider-side effects and reconcile interrupted executions before manually starting new runs. Queue completion without a terminal database record is treated as ambiguous. Real service fault injection remains a release gate.

CI now starts real PostgreSQL 16 and Redis 7 service containers. The durable-services integration test verifies persistence before worker startup, failed dispatch recovery, real queue execution and one recorded execution. For local execution use dedicated disposable databases with `ACTIONBRIDGE_TEST_POSTGRES_URL` and `ACTIONBRIDGE_TEST_REDIS_URL`; do not point tests at production.

Interrupted runs with stale heartbeats and missing/terminal queue jobs surface as `needs_review` in execution history. Inspect external provider activity before recording a review; recording it neither reverses nor retries a provider action. The 15-minute threshold is conservative and not proof that external effects are absent. An in-flight request cannot be forcibly undone.

## Free hosted portfolio deployment

Vercel hosts the Next.js frontend; a single free Render web service runs the API and worker using `node scripts/start-hosted.mjs`. Render can sleep during inactivity. The next request can take longer, and scheduled workflows can run late while the worker is asleep. A free Supabase project can also pause; restore it in Supabase before checking API readiness. The hosted setup has no uptime SLA. The Supabase application schema must be provisioned privately, with no Data API access for anonymous or authenticated Supabase roles. The launcher requires a TLS-verified PostgreSQL connection that honors the private schema search path, Redis, an encryption keyring and the frontend origin. It refuses to start on missing secrets or a wrong schema. Configure secrets directly in Render; never commit a connection string or encryption key. The API starts before the worker, avoiding competing initial migration processes. Provider OAuth credentials and signed webhook bindings are optional and must be configured separately before live integrations work.

Hosted Supabase uses session pooling (port 5432) with verified TLS and explicit `SET search_path` for each new connection. Startup logs include a sanitized error code only, never the connection URI. `28P01` means password authentication failed; `AB_SCHEMA` means the private schema or migration marker is unavailable.

For hosted Supabase, the launcher downloads the public Supabase Root 2021 CA over verified HTTPS from the Supabase certificate distribution endpoint, validates the CA identity and validity, and supplies `sslrootcert` with `verify-full` to both API and worker. TLS verification remains enabled; a CA download failure prevents startup. Certificate rotation requires reviewing the upstream CA identity.

### Release verification

Verify CI on the exact Git revision before deploying. Check the Vercel deployment revision and the live Render deployment commit independently. On Render, confirm the service points to the intended branch or select the verified commit explicitly. Compare the two deployment records after release.

Check `/health` and `/ready` on Render and through the Vercel proxy. Confirm PostgreSQL and Redis are healthy, then check the Render startup logs for the TLS and private-schema preflight and worker startup. Run a harmless deterministic workflow from an isolated test account to verify dispatch and execution.

## Google account sign-in
Create a Google Cloud OAuth Web application client with only openid, email and profile scopes. In Render, configure GOOGLE_SIGNIN_CLIENT_ID, GOOGLE_SIGNIN_CLIENT_SECRET, and GOOGLE_SIGNIN_REDIRECT_URI (the exact stable frontend origin followed by /api/auth/google/callback). Register that exact URI in Google Cloud. Do not place the secret in Vercel public variables or GitHub. The feature is disabled until configured. Preview origins redirect to the configured frontend before beginning OAuth. Google accounts use immutable verified subjects, with no automatic linking to existing password accounts. Google-only account deletion requires a recent (under five-minute) authenticated session and explicit confirmation. Google provider integration credentials remain separate. Only the OIDC identity is retained, never Google access or refresh tokens.

## Local development without Docker

Use Node.js 24, run `npm ci` and `npm run build` from the repository root. Copy `.env.example` to `.env`, replace the encryption key, set `QUEUE_DRIVER=memory` and keep `DATABASE_URL=pglite://./data/actionbridge-pg`. Start the API from the root so its relative database path resolves consistently:

```bash
node --env-file=.env apps/api/dist/index.js
```

In another terminal, run `npm run dev:web`. The API applies migrations at startup. Do not start a separate worker against the embedded database. For scheduled or durable background execution, use PostgreSQL and Redis with the full-stack deployment instead.

The example environment file contains placeholders only. Replace the all-zero key before startup. Google account sign-in is configured separately from provider integrations; the Docker Compose environment currently does not forward its dedicated variables, so use the hosted or explicit Node environment configuration for that feature.
