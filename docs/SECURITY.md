# Security model

## Controls

**Credentials.** App tokens and keys are encrypted with versioned AES-256-GCM, bound to their owner. AI clients never receive them: they hold ActionBridge tokens (`ab_mcp_...`), stored as SHA-256 digests and bound to an issuer and audience.

**Permissions.** Every call is checked against the endpoint, the token, the per-action rule, the connection's scopes and rate limits. New write actions are blocked until you allow them.

**Approvals.** A gated write is bound to a hash of its exact arguments and the connected account (or saved key), expires, and is consumed atomically on first use. A different argument or account, a second use or another client's token is refused. Each account can hold 50 waiting requests, of up to 256 KB of arguments each and 20 MB a day.

**Sign-in.** Passwords are hashed with scrypt. Sessions use `HttpOnly`, `SameSite=Lax` cookies, with CSRF tokens and origin checks on changes. Failed sign-ins are limited per account, and new accounts per hour, without relying on the caller's address. Google sign-in verifies the identity token, uses state and PKCE, and never links to an existing password account by email.

**OAuth.** PKCE (`S256`), single-use state and codes, validated redirect URIs and single-flight token refresh.

**Outbound requests.** Custom MCP servers, HTTP steps and media downloads require HTTPS and refuse private, loopback, link-local, CGNAT and cloud metadata addresses, with size and time limits.

**Incoming events.** GitHub and Slack signatures are verified over the raw body, with a replay window for Slack. Secret web addresses are stored as hashes.

**Logs.** Known secrets and token formats are redacted from activity records, errors and API responses.

## Limitations

- Rate limits are held in memory per process. Multiple API replicas need a shared store.
- Behind a reverse proxy, IP-based limits depend on a correctly trusted ingress chain. The service trusts `X-Forwarded-For`, so a direct caller can choose the address those limits see.
- Anyone can use up an account's sign-in attempts, or the hourly sign-up allowance, and block it for that window.
- A request already sent to a provider cannot be recalled by revoking a token or approval.
- External writes are not guaranteed to happen exactly once. Uncertain outcomes are held for review.
- Google classes some YouTube, Calendar and Gmail scopes as sensitive or restricted, and requires app verification for public users.
- The project has not had an independent security assessment or penetration test.

## Reporting a vulnerability

See the [security policy](../SECURITY.md).
