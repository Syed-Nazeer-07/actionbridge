# Security Model, Controls & Explicit Limitations

## Implemented Security Controls

1. **Credential Encryption at Rest:** Downstream OAuth access & refresh tokens are encrypted using versioned **AES-256-GCM** (`v{version}:{iv}:{tag}:{ciphertext}`) bound with per-tenant Additional Authenticated Data (`provider_connection:{userId}:{provider}`). Cross-tenant tampering fails authentication tag verification.
2. **Token Separation:** MCP clients receive short-lived ActionBridge-issued `ab_mcp_...` bearer tokens stored as SHA-256 digests (`mcp_access_tokens`) and bound to `issuer` and RFC 8707 `audience`. Downstream OAuth credentials are never transmitted to MCP clients, browser responses, or logs.
3. **OAuth 2.0 / 2.1 Hardening:** Mandatory PKCE (`S256`), cryptographically random single-use `oauth_states` and `mcp_oauth_codes`, RFC 7591 redirect URI allowlisting (`https:` or localhost HTTP only), and single-flight refresh locking.
4. **Password & Session Security:** Node `crypto.scrypt` with 16-byte random salts and `timingSafeEqual`; `HttpOnly`, `SameSite=Lax` session cookies; active session listing and revocation; CSRF double-submit header (`X-CSRF-Token`) + `Origin` validation on mutating routes; password-verified cascade account deletion.
5. **Server-Enforced Approval Workflow:** Write and destructive actions hash canonical sorted-key JSON arguments (`hashArguments`). Approvals are single-use (`approved` -> `consumed` atomically), short-lived, and fail closed if arguments change or expiry lapses.
6. **SSRF & Media Upload Guardrails:** `assertSafeExternalUrl` requires HTTPS, rejects embedded credentials and localhost/private/link-local/cloud-metadata/CGNAT IPs (both literal and post-DNS-resolution), and enforces `ALLOWED_MEDIA_HOSTS` and `MAX_MEDIA_UPLOAD_BYTES`.
7. **Webhook Signature Verification:** GitHub webhooks verify raw request bytes against `X-Hub-Signature-256` (`timingSafeEqual`); Slack webhooks verify `X-Slack-Signature` + 300-second timestamp window.
8. **Log & Error Sanitization:** `redactSecrets` strips sensitive keys and common provider token prefixes (`ghp_`, `xoxb-`, `ya29.`, `ntn_`, `ab_mcp_`, `Bearer ...`). Raw provider debug payloads stay in `internal_error_details` and are excluded from API/MCP responses.

## Webhook tenant routing (operator-managed interim control)

A signed webhook is not sufficient to authorize a tenant. Configure `GITHUB_WEBHOOK_OWNER_BINDINGS` as a JSON object mapping immutable GitHub repository IDs to ActionBridge user UUIDs, and `SLACK_WEBHOOK_OWNER_BINDINGS` mapping Slack team IDs to user UUIDs. A resource maps to exactly one tenant; only that tenant's workflows can receive events. Unconfigured, malformed, or unmapped sources fail closed. Keep signing secrets under operator control, and establish ownership out of band before configuring a binding. This interim mechanism is not self-service OAuth-verified installation provisioning. Multiple resources mapped to one tenant may trigger that tenant's matching event-type workflows; per-workflow source filters and fully managed subscriptions are follow-up work. Existing deployments must configure bindings before enabling webhooks.

## Workflow input validation

Create and update endpoints reject duplicate/unsafe step IDs, unknown or mismatched provider tools, and reserved execution metadata in action mappings. Runtime execution rechecks provider identity and reserved metadata; template resolution accesses only own properties and rejects prototype-related keys. Non-destructive workflow writes require explicit per-step owner consent (`allowAutomatedWrite: true`); destructive tools are blocked and older unapproved workflows fail closed. Runs capture a definition hash and reject changed/disabled/paused definitions at the start of execution or retry. Atomic claiming prevents simultaneous execution of a run. A database unique index enforces per-workflow event deduplication even under concurrent delivery; migration fails rather than silently deleting historical duplicate rows. This is interim authorization, not a full approval/resume UI; in-flight revocation and crash reconciliation remain release blockers.

## Security Limitations & Deployment Considerations

- **HTTPS Termination:** Local development runs over `http://127.0.0.1`. Production deployments MUST terminate TLS (HTTPS) in front of `apps/api` and `apps/web` so `Secure` cookies and bearer tokens are encrypted in transit.
- **In-Memory Sliding-Window Rate Limiter:** `@fastify/rate-limit` and `InMemoryToolRateLimiter` track counts per process. Multi-replica horizontal API deployments should configure a shared Redis store for `@fastify/rate-limit` and tool rate limiting.
- **OAuth App Verification & Scopes:** Google YouTube (`youtube.force-ssl`, `youtube.upload`) and Google Calendar scopes are classified as sensitive/restricted by Google and require Google OAuth app verification for external public users beyond test users.
- **Media egress:** YouTube media downloads now connect directly to a validated public IPv4 address using HTTPS with original-host TLS certificate verification, no redirects, a 30-second request timeout and bounded response buffering (maximum 100 MiB). IPv6-only media origins and nonstandard HTTPS ports are intentionally unsupported. Production egress firewall rules and aggregate concurrent-download memory limits remain recommended; the actual TLS transport requires independent live verification.

## Durable dispatch and interrupted runs

Redis mode uses a durable database dispatch record and stable queue job IDs. Missing queued or explicitly retryable jobs can be submitted after Redis recovers. Claimed running jobs are not automatically replayed: a crash may have occurred after an external write but before its database acknowledgment. Operators must reconcile the outcome before starting a new run. The reconciliation interface is implemented; broader PostgreSQL/Redis fault-injection testing remains open.

Interrupted execution reconciliation: a run with a heartbeat older than 15 minutes and no active queue job is quarantined as `needs_review`, never automatically replayed. Owners can record a confirmed review note through a tenant-scoped, CSRF-protected endpoint. `reconciled` means the owner recorded a review, not that the external action succeeded. Execution checks its claim before each step and rechecks the workflow definition before provider actions. An already in-flight external request cannot be revoked by these checks. Legacy running rows without a start time require operator investigation.

Approval decisions now use atomic owner/status/expiry guards, including revocation of unused approved requests. Expiry transitions preserve consumed and denied audit states. Approval does not execute a tool; the original client must submit the exact approved arguments. The UI requires acknowledgement of the redacted preview before approval.

## Google account authentication

Google OpenID Connect sign-in verifies signed identity tokens, issuer, audience, nonce, expiry and verified email. Browser-bound, expiring single-use state and PKCE protect the callback. Existing password accounts are not automatically linked by email. Google-only account deletion requires explicit confirmation and a recent session. The Google login client is separate from provider OAuth credentials.

### Browser and account hardening

- Password registration provisions the user, default MCP endpoint, tool policies and initial session in one database transaction. Unique email conflicts resolve safely even under concurrent signups. A failed provisioning transaction creates no account.
- Password sign-in and registration reject disallowed browser origins before processing credentials. Mutating session routes additionally verify the session-bound CSRF token. Production CORS no longer implicitly trusts loopback development origins; configure explicit HTTP(S) origins when needed. Non-browser API clients without an Origin header remain supported.
- Password-login failures derive a scrypt value for absent and Google-only accounts as well as password accounts. This reduces one timing distinction, but is not a guarantee against all user enumeration (registration still reports email conflicts).
- Application, OAuth and MCP responses default to private/no-store; sensitive browser routes also suppress referrers. The web server prevents framing, plugin-object embedding and cross-origin form submission using a targeted CSP and disables unused camera, microphone and geolocation permissions. This is not a full script CSP or a claim of XSS immunity.
- Frontend API calls are same-origin, reject redirects and malformed successful responses, and have bounded timeouts. An uncertain write response is never automatically retried. Authenticated page snapshots are invalidated after mutations. Cross-tab account changes and rejected sessions hide the previously verified workspace before revalidation. The lightweight identity view avoids fetching endpoint records when the browser does not use them.
- Reverse-proxy/IP rate limiting still depends on a correctly configured and trusted ingress chain; the current proxy-trust policy requires deployment-specific review before relying on it as a security boundary. An independent penetration test and real provider-account verification remain outstanding.
