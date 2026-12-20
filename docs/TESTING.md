# Testing and verification

## Run locally

Use Node.js 24 and install the locked dependencies. Build first because workspace packages generate declarations consumed by dependent packages.

```bash
npm ci
npm run build
npm run typecheck
npm test
npx playwright install chromium
npm run test:e2e
```

Playwright starts an isolated local API and production Next.js build. Its database is in memory. Do not point browser or integration tests at a live account or production database.

## Coverage

| Suite | Scope |
| --- | --- |
| Security and auth | Sessions, CSRF, tenant isolation, encryption and URL validation |
| Google sign-in | Mocked signed OpenID Connect identities, state and account isolation |
| Provider adapters | OAuth refresh, scopes and controlled upstream responses |
| MCP protocol | Discovery, client registration, tokens, tool execution and approval enforcement |
| Approval transitions | Atomic decisions, expiry and ownership |
| Workflows | Validation, retries, event deduplication and interrupted-run reconciliation |
| Durable services | PostgreSQL and Redis dispatch, queue execution and persistence |
| Browser E2E | Authentication, workspace navigation, tool policies, workflow creation and execution, responsive public pages |

CI provisions PostgreSQL 16 and Redis 7. To run the real-service suite locally, configure `ACTIONBRIDGE_TEST_POSTGRES_URL` and `ACTIONBRIDGE_TEST_REDIS_URL` for dedicated disposable services. On Linux CI installs Chromium and its system dependencies with `npx playwright install --with-deps chromium`.

## Verified baseline

The [CI run for 60dcef7](https://github.com/Syed-Nazeer-07/actionbridge/actions/runs/48803149761) passed on December 11, 2026. It verified the build, type checks, integration suite with PostgreSQL and Redis, and browser suite.

Use [GitHub Actions](https://github.com/Syed-Nazeer-07/actionbridge/actions/workflows/ci.yml) for the current status; this baseline is not a claim that later commits have passed.

## Limitations

Provider test stubs do not substitute for live OAuth consent or authenticated third-party write verification. The durable-services test covers queue startup and dispatch recovery, not every possible crash or network partition. Browser tests establish covered interactions, not a complete accessibility or visual audit. No formal penetration test or production SLA is claimed.

### Auth boundaries and accessibility regression

The account-boundary integration tests exercise cross-origin form rejection, duplicate form parameters, cache/privacy headers, backward-compatible compact identity reads, and atomic rollback after an injected policy-provisioning database error. They also race two requests for the same email and verify exactly one user, session, gateway and policy set.

The Playwright suite includes an axe-core scan for the public landing/signup, all eight primary workspace routes in their disconnected/empty states, dark integration directory, credential/command dialogs, and mobile navigation. It checks WCAG 2.0/2.1 Level A and AA automated rules with no rule exclusions, plus keyboard operation and viewport behavior. The scanner is development-only and does not load in the web application's runtime bundle. It requires Node.js 22.12+ (Node.js 24 recommended). Automated checks complement, but do not replace, manual screen-reader, accessibility and visual reviews across populated workflows and provider states.

Cross-tab sign-out and malformed successful HTTP responses have dedicated browser regression tests. The compact identity endpoint avoids the endpoint lookup, while the original `/api/auth/me` response remains backward compatible. Local/CI navigation benchmark samples are not representative of free-tier hosted cold starts.
