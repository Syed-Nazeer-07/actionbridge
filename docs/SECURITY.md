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

## Security Limitations & Deployment Considerations

- **HTTPS Termination:** Local development runs over `http://127.0.0.1`. Production deployments MUST terminate TLS (HTTPS) in front of `apps/api` and `apps/web` so `Secure` cookies and bearer tokens are encrypted in transit.
- **In-Memory Sliding-Window Rate Limiter:** `@fastify/rate-limit` and `InMemoryToolRateLimiter` track counts per process. Multi-replica horizontal API deployments should configure a shared Redis store for `@fastify/rate-limit` and tool rate limiting.
- **OAuth App Verification & Scopes:** Google YouTube (`youtube.force-ssl`, `youtube.upload`) and Google Calendar scopes are classified as sensitive/restricted by Google and require Google OAuth app verification for external public users beyond test users.
- **DNS Rebinding TOCTOU:** `assertSafeExternalUrl` validates DNS before `fetch`; high-security multi-tenant deployments uploading arbitrary user URLs should pair this with an egress proxy that restricts outbound TCP connections to non-private IP ranges at socket connect time.
