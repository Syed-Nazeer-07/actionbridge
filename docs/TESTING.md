# Testing

## Run locally

Use Node.js 24. Build first, because packages generate the types their dependents use.

```bash
npm ci
npm run build
npm run typecheck
npm test
npx playwright install chromium
npm run test:e2e
```

Browser tests start their own API with an in-memory database and a production web build. Never point tests at a live account or production database.

## Coverage

| Suite | Scope |
| --- | --- |
| Security and accounts | Sessions, CSRF, tenant isolation, encryption, address validation, password recovery |
| Sign-in | Google identities with signed test tokens |
| App adapters | OAuth refresh, scopes and simulated provider responses |
| MCP | Discovery, client registration, tokens, execution and approvals |
| Automations | Validation, triggers, retries, deduplication and recovery |
| Durable services | PostgreSQL and Redis dispatch and persistence |
| Browser | Main workflows, public pages and automated accessibility checks (axe, WCAG 2.1 A and AA) |

CI runs the durable-service tests against PostgreSQL 16 and Redis 7. To run them locally, set `ACTIONBRIDGE_TEST_POSTGRES_URL` and `ACTIONBRIDGE_TEST_REDIS_URL` to disposable services; otherwise they are skipped.

## Limitations

Simulated providers do not replace live consent and write checks. Automated accessibility checks do not replace manual review.
