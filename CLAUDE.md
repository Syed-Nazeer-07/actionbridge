# ActionBridge

One MCP endpoint for many apps, where writes wait for the user's approval. npm workspaces, TypeScript (ES modules): Next.js web app, Fastify API, BullMQ worker, PostgreSQL with Drizzle, Redis.

## Commands

Node 24 (same as CI). Run from the repository root.

```powershell
npm ci
npm run build                 # build first: packages provide each other's types
npm run typecheck
npm test                      # Vitest, tests/integration
npx playwright install chromium
npm run test:e2e              # needs a build, and ports 3000 and 4000 free
```

One test file: `npx vitest run tests/integration/<file>.test.ts`.

Run locally:

- With Docker: `docker compose up --build`
- Without Docker: in `.env` set `QUEUE_DRIVER=memory` and `DATABASE_URL=pglite://./data/actionbridge-pg`, then `node --env-file=.env apps/api/dist/index.js`, and `npm run dev:web` in a second terminal. Do not start a worker against the embedded database.

`.env` comes from `.env.example` and needs `ENCRYPTION_MASTER_KEYS`.

## Layout

| Path | Contents |
| --- | --- |
| `apps/web`, `apps/api`, `apps/worker` | UI, REST and MCP API, scheduled runs |
| `packages/mcp-server` | Rules, approvals, tool execution |
| `packages/providers` | App adapters |
| `packages/workflows` | Automation engine |
| `packages/db` | Schema, migrations in `drizzle/` |
| `packages/shared` | Types, encryption, safety checks |
| `evals/mcp` | Tool-choice and safety evals |

Guides are in `docs/` (start with `ARCHITECTURE.md`, `TESTING.md`, `DEPLOYMENT.md`).

## Rules

- Keep the safety model: new writes are blocked by default; approvals are single-use and bound to the exact arguments; MCP clients never see provider credentials; users are isolated from each other.
- Never log or return secrets.
- Never point tests or evals at a live account or production database.
- Hosted startup never changes the schema. A new file in `packages/db/drizzle/` has to be applied to the hosted database by hand (`docs/DEPLOYMENT.md`). Ask before doing that.

## Evals

After `npm run build:backend`:

```powershell
node evals/mcp/run.mjs
```

This runs the free checks. `--model-run` also sends cases to a model and uses your Claude quota, so ask first.

## Hosting

Web on Vercel, API and worker on Render, database on Supabase. After a release, `node scripts/check-live.mjs <commit-sha>` checks both. A daily GitHub workflow does the same.

## Done means

Build, typecheck and tests pass, plus `test:e2e` for UI or API changes. Add a test for changed behaviour. Simulated providers do not prove a real app connection works; say what was not checked.
