# Database Schema (`packages/db`)

The application defines 17 tables in `packages/db/src/schema.ts`. SQL migrations live in `packages/db/drizzle/`, including the initial schema and every later change. User-owned records use foreign keys and cascade relationships; transient OAuth state is stored separately.

| Table | Purpose | Key Indexes / Constraints |
| :--- | :--- | :--- |
| `users` | Password or Google identity accounts, and when the email was confirmed | Unique email and Google subject |
| `google_signin_states` | Expiring, browser-bound Google login state | State hash primary key |
| `sessions` | Cookie session hashes (`SHA-256`), CSRF tokens, user-agent/IP metadata | `token_hash` unique, `user_id` idx |
| `provider_connections` | Encrypted downstream OAuth/PAT/API credentials + granted scopes + health status | `(user_id, provider)` unique |
| `oauth_states` | Short-lived single-use OAuth state hashes + encrypted PKCE `code_verifier` | `state_hash` unique |
| `mcp_endpoints` | Per-user remote MCP gateway configuration, allowed providers, write approval policy | `slug` unique, `user_id` idx |
| `mcp_oauth_clients` | RFC 7591 dynamically registered MCP OAuth 2.1 clients | `client_id` unique |
| `mcp_oauth_codes` | Short-lived single-use MCP authorization codes + PKCE `S256` challenge + RFC 8707 resource | `code_hash` unique |
| `mcp_access_tokens` | SHA-256 hashed MCP bearer tokens with `issuer`, `audience`, `scopes`, `allowed_providers`, `revoked_at` | `token_hash` unique |
| `tool_policies` | Per-endpoint per-tool `enabled`, `require_approval`, and `max_calls_per_minute` | `(endpoint_id, tool_name)` unique |
| `action_approvals` | Pending/approved/denied/consumed/expired sensitive operations bound to `arguments_hash` | `(user_id, status)` idx |
| `idempotency_keys` | Cached responses for deduplicating retried write operations | `(user_id, tool_name, key_hash)` unique |
| `execution_logs` | Redacted audit trail (`mcp` / `explorer` / `workflow`), durations, safe errors & internal details | `(user_id, created_at)` idx |
| `workflows` | Automation definitions (`manual`, `schedule`, `webhook_incoming`, `webhook_github`, `webhook_slack`) + steps + retry policy | `user_id` idx |
| `github_webhook_subscriptions` | Registered GitHub Issues endpoints with encrypted signing secrets | One per workflow |
| `workflow_runs` | Run state, definition hash, heartbeat, event deduplication and review metadata | Unique workflow/event pair; dispatch index |
| `workflow_step_runs` | Per-step snapshots & status (`succeeded` steps are skipped on retry for idempotency) | `(workflow_run_id, step_id)` unique |
