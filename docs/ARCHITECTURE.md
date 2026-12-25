# Architecture & Engineering Tradeoffs

## 1. System Components

ActionBridge separates control-plane, protocol-gateway, integration-execution, and background automation into cohesive layers within a single npm workspace monorepo:

```text
  MCP Client (Claude / Cursor / Inspector)
         │
         │  Streamable HTTP (POST/GET/DELETE /mcp) + Bearer ab_mcp_...
         ▼
  [apps/api] Fastify 5 + @modelcontextprotocol/node + @modelcontextprotocol/server v2
         │
         ├──► OAuth 2.1 / Metadata (/.well-known/*, /oauth/*)
         ├──► Dashboard REST API (/api/*) ◄── Next.js 16 Same-Origin Proxy (apps/web)
         └──► ToolExecutionEngine (packages/mcp-server)
                   ├── 1. Endpoint & Token Allowlist Check
                   ├── 2. ToolPolicy Enabled & Rate Limit Check
                   ├── 3. Zod v4 Input Validation
                   ├── 4. ProviderConnection Scope Check
                   ├── 5. Canonical-Arg Hash Approval Gate
                   ├── 6. Idempotency Key Replay Guard
                   ├── 7. Single-Flight TokenManager Refresh
                   ├── 8. ProviderAdapter HTTP Execution
                   └── 9. Redacted ExecutionLogs Persistence

  [apps/worker] BullMQ Worker + Cron Scheduler
         └──► WorkflowEngine (packages/workflows)
                   ├── Deterministic {{trigger.*}} / {{steps.*}} interpolation
                   ├── Condition evaluation (no eval / no LLM)
                   └── Step-level idempotency via workflow_step_runs
```

The same engine also serves custom remote MCP servers that a user adds (their tools start blocked) and the HTTP request step in automations. Automations can be started manually, on a schedule, by a secret web address or by signed GitHub and Slack events. See [automations](AUTOMATIONS.md).

## 2. Key Engineering Decisions & Tradeoffs

### Official MCP SDK v2 (`@modelcontextprotocol/server@2.4.0`) with Per-Request Isolation
- **Decision:** Use `createMcpHandler` + `toNodeHandler` constructing a fresh `McpServer` instance per HTTP request/exchange, populated dynamically with only the tools enabled and authorized for the authenticated principal.
- **Why:** Prevents cross-session tool leakage or stream collisions in multi-tenant environments, and stays compatible with both 2025-era Streamable HTTP clients (`initialize` / `tools/list` / `tools/call`) and 2026-07-28 envelopes.
- **Tradeoff:** Stateless per-request construction does not push live `notifications/tools/list_changed` SSE alerts to idle clients; clients pick up newly toggled tools on their next `tools/list` request (`cacheMode: 'bypass'`).

### Separate MCP Tokens vs. Downstream Provider Credentials
- **Decision:** MCP clients never receive or see downstream provider tokens (`ya29.`, `ghp_`, `xoxb-`, `ntn_`). Clients hold ActionBridge-issued `ab_mcp_...` tokens verified against `mcp_access_tokens` (SHA-256 hash, issuer, and RFC 8707 audience).
- **Why:** Revoking or limiting an MCP client does not touch the user's app connections, and MCP clients do not receive downstream credentials.

### Server-Enforced Approvals Bound to Canonical JSON Arguments
- **Decision:** Rather than relying on client-side elicitation UIs (which many MCP clients do not support), `ToolExecutionEngine` computes a SHA-256 digest of deterministic sorted-key JSON arguments (`hashArguments(validatedArgs)`), creates a short-lived `pending` record in `action_approvals`, and rejects execution until the account owner approves it in `/approvals`. On retry with `_approvalId`, the database atomically transitions `status = 'approved'` -> `'consumed'` only if `tool_name` and `arguments_hash` match identically.
- **Why:** Works across every MCP client, prevents argument tampering between approval and execution, and blocks replay attacks.

### PostgreSQL + Drizzle ORM with PGlite Parity
- **Decision:** Standard PostgreSQL DDL (versioned migrations in `packages/db/drizzle/`) executed against `pg` in production/Docker and `@electric-sql/pglite` in embedded dev/tests.
- **Why:** Embedded tests use PostgreSQL-compatible SQL; CI additionally exercises actual PostgreSQL and Redis. This does not eliminate all environment differences.

### Monolith API + Dedicated Worker (No Microservice Sprawl)
- **Decision:** Two backend processes (`apps/api` and `apps/worker`) + one frontend (`apps/web`).
- **Why:** Avoids distributed RPC complexity while keeping long-running cron sweeps and retryable workflow jobs isolated from API HTTP latency.
