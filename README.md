<p align="center"><img src="apps/web/app/icon.svg" alt="ActionBridge logo" width="64" /></p>

<h1 align="center">ActionBridge</h1>
<p align="center">A unified gateway for AI tools, application integrations and controlled workflow automation.</p>

<p align="center">
  <a href="https://github.com/Syed-Nazeer-07/actionbridge/actions/workflows/ci.yml"><img src="https://github.com/Syed-Nazeer-07/actionbridge/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI status" /></a>
  <a href="docs/ARCHITECTURE.md">Architecture</a> · <a href="docs/MCP_GUIDE.md">MCP guide</a> · <a href="docs/DEPLOYMENT.md">Deployment</a>
</p>

## Overview

ActionBridge connects AI clients to external applications through an authenticated Model Context Protocol (MCP) gateway. It combines provider integrations, explicit permissions, human approvals and deterministic workflows in one workspace.

Instead of giving an AI client direct access to third-party credentials, ActionBridge issues scoped access tokens and enforces tool-level policies on the server.

[Open the hosted workspace](https://actionbridge-git-feat-phase1-das-b6cbae-syed-nazeer-ss-projects.vercel.app) — hosted preview; Vercel access restrictions may apply.

## Capabilities

| Capability | Description |
| --- | --- |
| Integrations | GitHub, Slack, Notion, Google Calendar and YouTube |
| MCP gateway | Streamable HTTP, OAuth 2.1 with PKCE, scoped client tokens |
| Tool explorer | Inspect input schemas and execute permitted provider operations |
| Workflows | Visual and JSON editing, triggers, transforms, conditions and actions |
| Approvals | Argument-bound, expiring, single-use approval records |
| Activity | Redacted execution history, run status and interrupted-run review |
| Account | Email/password and optional Google OpenID Connect sign-in |

Workflows do not require a language model. Provider actions require a valid connection and appropriate permissions; sensitive actions may require approval.

## Architecture

```mermaid
flowchart LR
    Web["Next.js workspace"] --> API["Fastify API"]
    AI["MCP client"] --> API
    API --> Engine["Policy and execution engine"]
    Engine --> Providers["Provider adapters"]
    API --> DB[("PostgreSQL")]
    DB --> Worker["Workflow worker"]
    Worker <--> Queue[("Redis / BullMQ")]
    Worker --> Engine
```

The web application handles account and workspace interactions. The API authenticates requests and applies permissions, approvals and provider scopes. The worker executes persisted workflow runs and scheduled jobs. PostgreSQL stores account and execution state; Redis supports durable background dispatch.

**Stack:** TypeScript, Next.js, React, Tailwind CSS, Fastify, PostgreSQL, Drizzle ORM, Redis, BullMQ, official MCP SDK, Vitest and Playwright.

## Local development

### Requirements

- Node.js 24 recommended (minimum declared version: 22)
- npm and Git
- Docker with Compose for the full stack

```bash
git clone https://github.com/Syed-Nazeer-07/actionbridge.git
cd actionbridge
cp .env.example .env
```

Generate a unique encryption key and replace the example value of `ENCRYPTION_MASTER_KEYS` in `.env`:

```bash
node -e "console.log('1:' + require('node:crypto').randomBytes(32).toString('hex'))"
docker compose up --build
```

Open http://127.0.0.1:3000. The API is available on port 4000. Docker provides PostgreSQL and Redis. Configure provider OAuth credentials separately if you want to connect real accounts.

For lightweight local development without Docker, use the embedded PGlite database with the memory queue. See [local setup and deployment](docs/DEPLOYMENT.md#local-development-without-docker). Do not run multiple processes against the same embedded database directory.

## Quality checks

```bash
npm ci
npm run build
npm run typecheck
npm test
npx playwright install chromium
npm run test:e2e
```

CI also provisions PostgreSQL 16 and Redis 7 for real-service integration coverage. The latest verified application revision, [e01868d](https://github.com/Syed-Nazeer-07/actionbridge/actions/runs/46095267342), passed the production build, type checks, 19 integration tests and 11 browser tests. See [testing](docs/TESTING.md) for coverage and limitations.

## Repository structure

```text
apps/
  api/          HTTP API, OAuth and MCP endpoints
  web/          Public site, authentication and workspace
  worker/       Workflow dispatch, execution and scheduling
packages/
  db/           Schema, migrations and database access
  shared/       Types, cryptography and security utilities
  providers/    External application adapters
  mcp-server/   Protocol gateway and policy enforcement
  workflows/    Workflow definitions and execution engine
tests/          Integration and browser tests
docs/           Engineering and operation guides
scripts/        Hosted service startup
```

## Documentation

| Guide | Purpose |
| --- | --- |
| [Architecture](docs/ARCHITECTURE.md) | System design and trade-offs |
| [Database](docs/DATABASE_SCHEMA.md) | Persistence and migrations |
| [MCP](docs/MCP_GUIDE.md) | Client setup and authorization |
| [Integrations](docs/PROVIDERS_OAUTH_SETUP.md) | Provider credentials and OAuth |
| [Tool reference](docs/TOOLS_REFERENCE.md) | Available provider operations |
| [Security](docs/SECURITY.md) | Controls, threat boundaries and limitations |
| [Deployment](docs/DEPLOYMENT.md) | Local setup and hosted operation |
| [Testing](docs/TESTING.md) | Reproducible verification |

## Project status

ActionBridge is a portfolio-stage engineering project. The free hosted environment may sleep, delaying requests and scheduled workflows. Provider credentials, webhook ownership bindings and OAuth consent are deployment-specific. The automated tests exercise controlled upstream responses; they do not establish that every live third-party write operation has been verified.

The system is not a guarantee of exactly-once external side effects or a production uptime SLA. Review the security and deployment guides before using it with sensitive accounts.

## Author

[Syed Nazeer](https://github.com/Syed-Nazeer-07)
