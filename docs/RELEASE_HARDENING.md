# Release hardening register

Baseline audited: `ea524bf` (15 December 2026). This is a living engineering register, not a penetration test or certification.

| Priority | Finding and evidence | Acceptance criteria | State |
|---|---|---|---|
| P0 | Scheduler previously evaluated only the current minute and ignored persisted `nextRunAt` (`apps/worker/src/scheduler.ts`). | Persist run rows and cursor atomically; explicit bounded missed-occurrence policies; concurrent worker, restart and real-service regression tests. | Merged in PR #17; CI passed; hosted verification pending. |
| P1 | Cron previously validated field count only and searched just 31 days ahead (`packages/workflows/src/cron.ts`). | Reject malformed fields and impossible schedules; find rare UTC occurrences; preserve documented day matching semantics. | Merged in PR #17; CI passed. |
| P1 | MCP authorization and consent routes conditionally check registered redirect URIs only when a client record exists (`apps/api/src/routes/mcp.ts`). | Reject unknown clients, invalid redirect URIs, out-of-scope requests and unbound resources; regression test registration and supported client compatibility. | Merged in PR #18; CI passed; external client verification pending. |
| P1 | Consent previously depended on the currently authenticated session at decision time, even if a different account was shown. | Require an expiring session-bound proof of the reviewed client, scope, destination, and endpoint on both approval and denial; reject stale or changed consent. | Implemented on review branch; CI and external client verification pending. |
| P1 | Production Google OIDC configuration is enabled, but no completed live consent and callback proof is available. | Authorized isolated Google account completes or cancels sign-in; no credentials or tokens in logs. | Blocked on authorized test identity/browser verification. |
| P1 | Provider tests use controlled upstream responses; live provider operations and MCP client interoperability are not comprehensively verified. | Use isolated authorized provider resources and test read-only calls, token scope/revocation and explicitly approved writes. | Open; credentials and external permissions required. |
| P1 | Existing durable dispatch and reconciliation are implemented; broader fault injection remains incomplete. | Verify PostgreSQL/Redis interruption, duplicate delivery, worker death and safe ambiguous-run quarantine in disposable environments. | Partially covered; expand tests. |
| P1 | Render build rejected module compile cache (7% measured benefit); previous API startup was 12.01 seconds. | Comparable production startup samples and public browser timings; no artificial keepalive or auth bypass. | Open infrastructure/performance limitation. |
| P2 | Last live browser audit used an empty account; mobile viewport and precise timing were unavailable. | Populated workflows, approvals and activity; keyboard, responsive, slow-network and error-state coverage. | Open. |
| P2 | Operator-configured webhook ownership bindings and no full workflow approval/resume lifecycle. | Ownership-verified subscriptions, per-workflow source filtering and fail-closed approval resume. | Open product hardening. |

Dependency/license audit, complete authorization review, accessibility review and independent security assessment remain outstanding. Do not describe the hosted preview as a commercial uptime or security guarantee. Existing free infrastructure remains unchanged.
