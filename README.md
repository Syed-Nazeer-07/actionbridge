<div align="center">
  <img src="apps/web/app/icon.svg" width="72" alt="ActionBridge logo" />

  <h1>ActionBridge</h1>
  <p><strong>A controlled gateway between AI clients and external applications.</strong></p>
  <p>Connect services, expose scoped MCP tools, and run deterministic workflows with human approval where required.</p>
  <p><a href="https://actionbridge-sigma.vercel.app">Hosted workspace</a> &nbsp;·&nbsp; <a href="#local-development">Quick start</a> &nbsp;·&nbsp; <a href="docs/MCP_GUIDE.md">MCP guide</a> &nbsp;·&nbsp; <a href="docs/TOOLS_REFERENCE.md">Tool reference</a></p>
  <p><sub>Next.js · Fastify · TypeScript · PostgreSQL · Redis · MCP</sub></p>
  <a href="https://github.com/Syed-Nazeer-07/actionbridge/actions/workflows/ci.yml"><img alt="Main branch CI" src="https://github.com/Syed-Nazeer-07/actionbridge/actions/workflows/ci.yml/badge.svg?branch=main" /></a>
</div>

---

## Overview

ActionBridge connects AI clients to third-party services through an authenticated Model Context Protocol (MCP) gateway. Instead of handing third-party credentials to a client, it issues scoped access tokens and enforces permissions on the server.

The same workspace supports tool exploration, provider connections, approvals, run history and deterministic workflows that do not require a language model. It can message you on Telegram or Slack when something waits for approval, and, once an email sender is configured, offers password reset and email confirmation.

## Integrations

The [tool reference](docs/TOOLS_REFERENCE.md) documents 70 tools across 17 providers. A valid connection and the relevant provider scopes are required.

| Provider | Tools | Example capabilities |
| --- | ---: | --- |
| YouTube | 13 | Search videos, inspect channel analytics, manage playlists |
| GitHub | 10 | Inspect repositories, read files, create issues |
| Google Calendar | 7 | List calendars and events |
| Notion | 6 | Search pages, query data sources, update properties |
| Slack | 5 | Read conversations, send messages |
| Discord | 4 | List bot servers and text channels, send approved messages |
| Telegram | 2 | List chats that reached your bot, send approved messages |
| Todoist | 5 | List projects and tasks, create and complete tasks |
| Google Drive | 9 | Inspect Docs and Sheets metadata. List app-authorized files, create folders, text files and spreadsheets, add spreadsheet rows, rename files |
| Gmail and Outlook | 3 | List labels or folders, send approved email with Gmail |
| Vercel, Netlify and Railway | 3 | List projects or sites |
| Linear, Jira and Trello | 3 | List teams, projects or boards |

See the [beta operations guide](docs/BETA.md) for verification status, consent setup, monitoring and cleanup.

Write and destructive operations default to disabled on new MCP endpoints and require explicit approval.

## How the gateway works

1. **Connect** a provider account with the permissions required for your use case.
2. **Configure** an MCP endpoint and its allowed tools, or create a workflow.
3. **Execute** permitted operations; approval policies gate sensitive actions.
4. **Review** redacted execution history, workflow status and interrupted runs.

| Workspace capability | Implementation |
| --- | --- |
| MCP gateway | Streamable HTTP, OAuth 2.1 with PKCE, scoped client tokens |
| Tool explorer | Inspect input schemas and execute permitted operations |
| Workflows | Visual and JSON editing, triggers, transformations, conditions and actions |
| Approvals | Argument-bound, expiring, single-use records |
| Account | Email/password and optional Google OpenID Connect |

> The hosted workspace is a free portfolio-stage environment. Cold starts and deployment-specific provider configuration apply.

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

- Node.js 24 recommended (minimum declared version: 22.12)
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

CI also provisions PostgreSQL 16 and Redis 7 for real-service integration coverage. The December 11, 2026 [verified release baseline](https://github.com/Syed-Nazeer-07/actionbridge/actions/runs/48803149761) passed the production build, type checks, integration suite and browser suite. See [testing](docs/TESTING.md) for coverage and limitations.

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
