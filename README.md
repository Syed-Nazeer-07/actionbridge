# ActionBridge

**Universal MCP Integration & Automation Platform**

ActionBridge lets users connect external applications (YouTube, GitHub, Notion, Slack, and Google Calendar), configure granular tool permissions and human approvals, expose an authenticated remote **Model Context Protocol (MCP)** Streamable HTTP server (`@modelcontextprotocol/server@2.4.0`), and run deterministic multi-step workflows without requiring a paid LLM API.

## Architecture Overview

ActionBridge cleanly separates three responsibilities inside a TypeScript monorepo:

1. **MCP Server (`packages/mcp-server`)**: Exposes tools over **Streamable HTTP** (`POST`/`GET`/`DELETE /mcp`) with OAuth 2.1 + PKCE (`S256`), RFC 9728 Protected Resource Metadata, RFC 8414 Authorization Server Metadata, RFC 7591 Dynamic Client Registration, and RFC 8707 audience-bound bearer tokens.
2. **Integration Platform (`packages/providers` + `apps/api`)**: Manages downstream OAuth 2.0 + PKCE connections, AES-256-GCM encrypted token storage, single-flight token refresh, scope enforcement, rate limiting, server-enforced approvals, and redacted audit logging.
3. **Workflow Engine (`packages/workflows` + `apps/worker`)**: Executes deterministic manual, cron-scheduled, and HMAC-verified webhook automations (`action`, `transform`, `condition` steps) over BullMQ + Redis with step-level idempotent retry recovery.

## Workspace Layout

```text
actionbridge/
├── packages/
│   ├── shared/       # AES-256-GCM keyring, scrypt, PKCE, SSRF guard, secret redaction, typed errors
│   ├── db/           # Drizzle ORM PostgreSQL schema (15 tables), migrations, PGlite/Postgres adapter
│   ├── providers/    # YouTube, GitHub, Notion, Slack, Google Calendar adapters (41 tools)
│   ├── mcp-server/   # ToolExecutionEngine, OAuth 2.1 provider, Streamable HTTP McpServer factory
│   └── workflows/    # Deterministic template interpolation, cron matcher, WorkflowEngine
├── apps/
│   ├── api/          # Fastify 5 REST API, OAuth endpoints, /mcp Streamable HTTP, webhooks
│   ├── worker/       # BullMQ background job runner & scheduled cron sweep
│   └── web/          # Next.js 16 + Tailwind CSS v4 developer dashboard
├── tests/
│   ├── integration/  # Vitest security, provider, MCP protocol & workflow integration suite
│   └── e2e/          # Playwright browser E2E suite
└── docs/             # Architecture, schema, MCP, OAuth, tools, security, deployment & test reports
```

## Quick Start (Local Development)

### Prerequisites

- Node.js `>= 22` (`v24.19.0` tested)
- npm `>= 10`
- Optional: Docker Desktop / PostgreSQL 16 + Redis 7 (ActionBridge also supports embedded `pglite://` + `QUEUE_DRIVER=memory` for zero-dependency local dev and testing)

### 1. Install & Configure

```bash
cp .env.example .env
# Generate a strong 32-byte encryption key:
# node -e "console.log('1:' + require('crypto').randomBytes(32).toString('hex'))"
npm install
npm run build
```

### 2. Run Migrations

```bash
npm run db:migrate
```

### 3. Start Services

In separate terminals (or via `docker compose up --build`):

```bash
npm run dev:api     # http://127.0.0.1:4000
npm run dev:worker  # background queue & cron scheduler
npm run dev:web     # http://127.0.0.1:3000
```

## Testing

```bash
npm run typecheck   # Typecheck all 8 workspaces
npm run build       # Build backend + Next.js production bundle
npm test            # Vitest integration, security, MCP v2, and workflow suites
npm run test:e2e    # Playwright Chromium browser E2E suite
```

## Documentation

- [Architecture & Engineering Tradeoffs](docs/ARCHITECTURE.md)
- [Database Schema](docs/DATABASE_SCHEMA.md)
- [MCP Client Integration Guide](docs/MCP_GUIDE.md)
- [Provider OAuth & Credential Setup](docs/PROVIDERS_OAUTH_SETUP.md)
- [Complete Tool Reference (41 Tools)](docs/TOOLS_REFERENCE.md)
- [Security Model & Limitations](docs/SECURITY.md)
- [Deployment Guide](docs/DEPLOYMENT.md)
- [Verification Report](docs/VERIFICATION_REPORT.md)
