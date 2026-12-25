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
2. Run `rotateEncryptedConnections(db, keyring)` and `rotateEncryptedGitHubWebhooks(db, keyring)` from `@actionbridge/db` to re-encrypt both provider and registered webhook credentials to `v2` before removing old keys.
3. Once verified, remove key version `1` from `ENCRYPTION_MASTER_KEYS`.

## 4. Monitoring & Health Endpoints

- `GET /health` — Live PostgreSQL & Redis connectivity + latencies + MCP SDK version + registered provider/tool count.
- `GET /ready` — Readiness probe (returns `503` if PostgreSQL is unreachable).
- `GET /ready/automation` — Requires a live durable worker and recent successful scheduler and dispatcher sweeps.
- `GET /metrics` — HTTP counters and 15-second cached gauges from stored tool and workflow outcomes. Replace dashboards using the two old route-only counters with `actionbridge_tool_records` and `actionbridge_workflow_runs`. See [beta operations](BETA.md).

## Durable workflow dispatch

In Redis mode the API and scheduler persist run rows, and the worker polls queued/retrying records every five seconds and submits stable BullMQ job IDs. Redis outages leave recoverable records in PostgreSQL; API requests never fall back to synchronous provider execution. A worker is required. Runs already marked running are deliberately not replayed automatically: inspect provider-side effects and reconcile interrupted executions before manually starting new runs. Queue completion without a terminal database record is treated as ambiguous. Real service fault injection remains a release gate.

CI now starts real PostgreSQL 16 and Redis 7 service containers. The durable-services integration test verifies persistence before worker startup, failed dispatch recovery, real queue execution and one recorded execution. For local execution use dedicated disposable databases with `ACTIONBRIDGE_TEST_POSTGRES_URL` and `ACTIONBRIDGE_TEST_REDIS_URL`; do not point tests at production.

Interrupted runs with stale heartbeats and missing/terminal queue jobs surface as `needs_review` in execution history. Inspect external provider activity before recording a review; recording it neither reverses nor retries a provider action. The 15-minute threshold is conservative and not proof that external effects are absent. An in-flight request cannot be forcibly undone.

## Free hosted portfolio deployment

Vercel hosts the Next.js frontend; a single free Render web service runs the API and worker using `node scripts/start-hosted.mjs`. Render can sleep during inactivity. The next request can take longer, and scheduled workflows can run late while the worker is asleep. A free Supabase project can also pause; restore it in Supabase before checking API readiness. The hosted setup has no uptime SLA. The Supabase application schema must be provisioned privately, with no Data API access for anonymous or authenticated Supabase roles. The launcher requires a TLS-verified PostgreSQL connection that honors the private schema search path, Redis, an encryption keyring and the frontend origin. It refuses to start on missing secrets or a wrong schema. Configure secrets directly in Render; never commit a connection string or encryption key. The API starts before the worker, avoiding competing initial migration processes. Provider OAuth credentials and signed webhook bindings are optional and must be configured separately before live integrations work.

Hosted Supabase uses session pooling (port 5432) with verified TLS and explicit `SET search_path` for each new connection. The API checks the private schema on every new pool connection and requires its existing migration ledger. The launcher starts the worker only when the API confirms it is listening. The hosted worker verifies the applied migrations before dispatching work.

The launcher loads the pinned public Supabase Root 2021 CA bundled under `scripts/certs/` and supplies `sslrootcert` with `verify-full` to both processes. The fingerprint and validity checks fail closed. Review the certificate from the [official Supabase distribution](https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt) and update the pin together when it rotates. An expired certificate prevents startup.

### Account email, notices and cleanup

Password reset and email confirmation appear only when `EMAIL_FROM` and either `RESEND_API_KEY` or `BREVO_API_KEY` are set on the API. Check the sender's current free limits and address rules before relying on it; sending to other people normally needs a domain you have verified. Apply `packages/db/drizzle/0009_email_verification.sql` before deploying this version: production startup checks the migration ledger and does not change the schema, so record it there too:

```sql
BEGIN;
ALTER TABLE actionbridge."users" ADD COLUMN IF NOT EXISTS "email_verified_at" timestamptz;
INSERT INTO actionbridge."_actionbridge_migrations" ("name") VALUES ('0009_email_verification.sql') ON CONFLICT ("name") DO NOTHING;
COMMIT;
```

 Resetting a password revokes every session and client token. If the address was never confirmed, it also pauses that account's automations and turns off its approval notices.

Approval notices are chosen per account under Settings and use that account's connected Telegram bot or Slack workspace. A notice carries a short redacted summary and a dashboard link. It is sent once, at most ten in ten minutes, and a failed send does not block the request.

The worker removes expired sessions, OAuth states and successful replay records two minutes after it starts and then daily. Set `RETENTION_CLEANUP=off` to run `scripts/retention.mjs` by hand instead.

A sleeping free host cannot run schedules. The dashboard marks runs that started more than five minutes late and schedules that are overdue, and tells a waiting visitor that the server is still responding. An always-on instance is a recurring cost.

### Free hosting tradeoffs

The [Render free service](https://render.com/docs/free) sleeps after inactivity and can delay a fresh request or scheduled execution. The launcher logs elapsed time to the API listening and worker launch separately from the platform's wake and routing delays. PostgreSQL determines API readiness. Redis can reconnect independently, and persisted runs wait for the worker to dispatch them.

[Vercel Hobby functions](https://vercel.com/docs/functions/limitations) have a bounded invocation duration and cannot host this continuously running BullMQ worker as-is. [Cloudflare Workers](https://developers.cloudflare.com/workers/platform/limits/) also use a different runtime and request lifecycle. [Railway Free](https://docs.railway.com/pricing/plans) is metered and may sleep, so it does not establish an always-on replacement within the free budget. This deployment keeps the existing Singapore backend and database topology. There are no synthetic keep-alive jobs.

### Release verification

Verify CI on the exact Git revision before deploying. Check the Vercel deployment revision and the live Render deployment commit independently. On Render, confirm the service points to the intended branch or select the verified commit explicitly. Compare the two deployment records after release.

Check `/health` and `/ready` on Render and through the Vercel proxy. Confirm PostgreSQL and Redis are healthy, then check the Render startup logs for the API startup timing and worker startup. Run a harmless deterministic workflow from an isolated test account to verify dispatch and execution.

## Google account sign-in
Create a Google Cloud OAuth Web application client with only openid, email and profile scopes. In Render, configure GOOGLE_SIGNIN_CLIENT_ID, GOOGLE_SIGNIN_CLIENT_SECRET, and GOOGLE_SIGNIN_REDIRECT_URI (the exact stable frontend origin followed by /api/auth/google/callback). Register that exact URI in Google Cloud. Do not place the secret in Vercel public variables or GitHub. The feature is disabled until configured. Preview origins redirect to the configured frontend before beginning OAuth. Google accounts use immutable verified subjects, with no automatic linking to existing password accounts. Google-only account deletion requires a recent (under five-minute) authenticated session and explicit confirmation. Google provider integration credentials remain separate. Only the OIDC identity is retained, never Google access or refresh tokens.

## Local development without Docker

Use Node.js 24, run `npm ci` and `npm run build` from the repository root. Copy `.env.example` to `.env`, replace the encryption key, set `QUEUE_DRIVER=memory` and keep `DATABASE_URL=pglite://./data/actionbridge-pg`. Start the API from the root so its relative database path resolves consistently:

```bash
node --env-file=.env apps/api/dist/index.js
```

In another terminal, run `npm run dev:web`. The API applies migrations at startup. Do not start a separate worker against the embedded database. For scheduled or durable background execution, use PostgreSQL and Redis with the full-stack deployment instead.

The example environment file contains placeholders only. Replace the all-zero key before startup. Google account sign-in is configured separately from provider integrations; the Docker Compose environment currently does not forward its dedicated variables, so use the hosted or explicit Node environment configuration for that feature.

### Measuring workspace performance

The API startup log now reports `processToEntryMs` (Node bootstrap and static imports), `serverSetupMs` (application initialization), `listenMs`, and `processToReadyMs`. Compare these with the hosted launcher's startup duration; neither measures the platform's complete wake and request-routing delay.

The browser suite emits `WORKSPACE_BENCHMARK` and attaches a JSON report measuring hard document loads (heading and verified primary API response) and warm shell navigation across all eight workspace routes. These local production-build results are not hosted cold-start benchmarks. Compare like-for-like runs and record network conditions; do not infer an end-to-end latency guarantee from database or API timings. The test also verifies that warm sidebar navigation causes no new document request or session verification.

### Optional build-time Node module cache

Production startup instrumentation recorded 8.82 s before the API entry point and 1.79 s for application setup on December 15, 2026. To target the import phase without changing HTTP routes or database guarantees, `npm run build:backend` runs `scripts/prepare-hosted-cache.mjs` after compilation. It imports the API module graph in isolated Node processes without production credentials and compares two uncached and two cached samples. The preparation run is excluded. A cache is retained only if the average improves by at least 10%; unsupported runtimes, failed measurements and negligible improvements fall back to normal startup. The generated cache lives under the ignored API build output, not in the repository. The launcher uses it only when the Node version, OS and architecture match. Set `NODE_DISABLE_COMPILE_CACHE=1` to disable it. Existing TLS, migration and authentication checks remain mandatory. Build-host timings and Node process startup timings do not measure Render's complete idle wake-up latency. Compare production `processToEntryMs` on the same hosting plan before claiming a cold-start improvement.

### Durable UTC scheduling and missed occurrences

Scheduled workflows persist the next unprocessed occurrence in `workflows.next_run_at`. On startup and every 30 seconds, the worker selects due cursors, locks each workflow row, inserts its scheduled run records using stable minute-based event IDs, and advances the cursor in the same database transaction. Redis dispatch is separate from that commit, so queue outages cannot erase committed runs. A failed transaction leaves the cursor unchanged. Concurrent schedulers cannot create duplicate event records. Existing schedules default to **skip** (no replay of missed occurrences). The workflow editor exposes explicit `triggerConfig.missedPolicy` choices:

- `skip`: run only a matching current UTC minute.
- `run_latest`: process the latest matching unprocessed minute within the last 24 hours.
- `catch_up`: process at most the 10 most recent matching unprocessed minutes within the last 24 hours, oldest first. Older and excess occurrences are deliberately skipped.

Catch-up is opt-in and may execute authorized writes later than originally expected. It is not replay of an interrupted or ambiguous run; existing interrupted-run quarantine and reconciliation still apply. A paused or disabled workflow is not backfilled when resumed, and execution-definition changes reset the cursor. Metadata-only edits preserve the persisted cursor. Missing legacy cursors do not backfill. Cron accepts numeric five-field UTC expressions (Sunday 0; day-of-month and day-of-week are ANDed, as before). Invalid fields and impossible future dates are rejected on create or schedule edit. Scheduled payloads record the original UTC minute, the selected policy and observed scheduling delay. The free service still cannot execute while asleep; recovery happens only once a worker is running. This is bounded recovery, not an uptime or exactly-once external-side-effect guarantee.

### Per-workflow signed webhook source filters

A deployment's `GITHUB_WEBHOOK_OWNER_BINDINGS` maps stable repository IDs to ActionBridge users, and `SLACK_WEBHOOK_OWNER_BINDINGS` maps stable team IDs to users. The signed incoming resource must first match that trusted binding. In the workflow editor, an optional GitHub repository ID (`triggerConfig.repositoryId`, a decimal string), Slack team ID (`teamId`), and Slack channel ID (`channelId`) further narrow the applicable workflows. Existing `event`, `action`, and `eventType` filters still apply. A channel filter compares the top-level signed Slack event's channel; events without that channel field are not eligible. Missing source filters preserve legacy owner-scoped routing. Filters never create or expand an owner binding; external provider setup and ownership verification still require an authorized operator. Use exact IDs rather than display names.

### Registered GitHub Issues webhooks

For a dedicated self-service endpoint, choose the Registered GitHub Issues source mode in the workflow editor and save. In Manage webhook, enter the repository's exact owner/name. ActionBridge checks the connected user's GitHub repository administration permission using GitHub's authenticated [repository API](https://docs.github.com/en/rest/repos/repos#get-a-repository), binds the returned stable repository ID, and creates a unique endpoint with an encrypted random signing secret. The user must manually configure the repository webhook with the generated URL and one-time secret, JSON content type, and Issues events only. See [GitHub signature validation](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries).

Each delivery is checked against the raw body signature, bound repository ID, current workflow source and live repository administration permission. Redirects are not followed. Non-Issues events are ignored, missing/invalid signatures or lost privileges fail closed, and identical signed payloads deduplicate even if the unsigned delivery header changes. Registered workflows are excluded from the legacy operator-managed GitHub ingress. Revoke the endpoint to reject subsequent deliveries. Revocation does not cancel previously queued or in-flight runs. If the repository is renamed, re-register it; the original name and stable ID must both verify. The generated signing secret is not returned by status/list endpoints. If it is lost, revoke the endpoint and generate another. An inactive source mode prevents the existing endpoint from dispatching; revoke old endpoints before reusing a workflow for a different source.

This is deliberately limited to GitHub Issues events; Slack still requires the operator-managed signed and owner-bound route. The GitHub administrator lookup is an additional external request per signed event, so availability and GitHub API quota can affect delivery. Use GitHub's delivery history to redeliver failed deliveries after recovery. A free sleeping host can delay or miss provider delivery attempts. This is not a guarantee of external exactly-once delivery. Migration 0008 must be applied to the configured private schema before deploying the updated API.

### Deferred MCP transport and dependency audit

Dashboard, metadata, and health API module evaluation no longer eagerly imports the MCP SDK; valid MCP protocol requests initialize the shared transport once, before socket hijacking. The worker imports only the execution engine. The first MCP call pays the deferred initialization cost. OAuth token errors preserve the SDK error class through lazy import. CI verifies the static import boundary using Node 24's module-resolution hooks and retains protocol integration tests. Hosted startup measurements, not module count alone, determine actual speed improvement.

CI now records npm advisory reports for the production dependency tree and all dependencies, plus a lockfile license inventory. The private CI artifact contains the package names, advisory URLs, ranges, suggested fixes, and license metadata; it does not include credentials or dependency registry URLs. Missing license metadata requires manual review. CI fails if a known advisory appears in either scope or the report cannot be generated. Targeted npm overrides replace vulnerable cross-spawn and the old esbuild nested under @esbuild-kit/core-utils; migration generation was verified with the patched tooling. A clean npm audit is advisory coverage, not a security certification.

### Expanded integrations

Discord and Todoist use user-supplied official tokens verified by the provider before storage; no host-side OAuth configuration is required. Google Drive requires a dedicated OAuth client as described in [Provider setup](PROVIDERS_OAUTH_SETUP.md#8-google-drive-dedicated-oauth-client), the Drive API enabled, and the exact API callback registered. Leave the integration unconfigured rather than reusing login credentials. Existing MCP provider and tool allowlists remain unchanged; workspace owners can enable the newly added providers and their individual tools explicitly. No database migration is required for these adapters.
