# Per-run workflow write approvals

For supported write tools, the workflow editor offers either explicit automated authorization or an approval for every run. Destructive tools remain unavailable in workflows.

- A run pauses before a gated write and stores a redacted preview of validated, resolved parameters. The owner can inspect that preview in run history or the central Approvals inbox, approve and resume, or decline and stop the run. The workspace pending-approval counter includes active workflow approvals.
- Approval expires ten minutes after the checkpoint; expiry or denial fails the run without dispatching the gated write.
- Approval binds the tool, provider and canonical validated arguments to the current workflow definition. An edited definition, changed arguments, expired approval or duplicate decision cannot authorize a different write.
- The approval is consumed before the provider call. If execution becomes uncertain after consumption, the run requires review rather than automatically replaying the write.
- Resumption creates a new durable dispatch generation. Older queue jobs cannot resume the run. Successful steps are not repeated. If a redacted previous output cannot reconstruct the exact approved arguments, the run fails closed.
- Prior completed writes are not rolled back when a later approval is declined. Approving a workflow step is not an undo mechanism.
- A sleeping free-tier worker may delay execution. If the grant expires before the worker resumes, a new run is required.

Apply `packages/db/drizzle/0007_workflow_run_approvals.sql` to the configured private schema before deploying API or worker code that reads the added fields. The migration is additive; old queued runs use generation zero.

Tests: `tests/integration/workflow-run-approvals.test.ts` uses a simulated upstream; `tests/integration/durable-services.test.ts` includes a PostgreSQL/Redis checkpoint and resume scenario. Neither sends real messages to a provider.

## Write recovery and rollout

Workflow actions use a stable run/step key. MCP and Explorer callers must supply a stable idempotency key to deduplicate separate requests. Repeating the same action with a different key or in a new run can have another effect.

The existing idempotency table stores a reservation (response_status 102, empty payload) before provider dispatch. Only the owning row ID can record success (200). Completed responses are reusable for 24 hours and replaced atomically on the next use after expiry. New fingerprints include the connection ID and external account ID when available. Legacy completed results retain argument-only matching until expiry. No schema change is required.

Once a write enters the adapter, failures conservatively require investigation, even when the provider may have rejected it. A 102 row can represent an active call or a lost acknowledgement. It stays blocked even after its nominal expiry. Never purge 102 rows by age. A crash after reservation and before dispatch may therefore require manual review. Reads still use normal retry budgets.

1. Check the run, timestamp, destination and provider history. Stop related automation if effects are unclear.
2. Record the evidence in the run's reconciliation note. Reconciliation neither releases the key nor repeats the operation.
3. Only start a fresh run after verifying it is safe to repeat every earlier effect. Escalate unresolved outcomes to the operator.

Deploy API and worker together after draining old processes. Older binaries do not understand pending reservations. Before rollback, suspend writes and reconcile pending records. Avoid mixed-version writers.

Memory API and durable worker both sweep expired workflow approvals every five seconds in batches of 100. Decisions also check expiry under a lock.

## Incoming web address

An automation can start when another service sends a `POST` to its own address, `/api/hooks/<automation id>/<secret>`.

- The address is shown once. Creating a new one or removing it stops the old one at once. Only a hash of the secret is stored, and application request logs hide it. Proxy or host logs in front of the API may still record full addresses.
- Accepts JSON or form data up to 256 KB, at most 30 calls a minute per address and caller. The body becomes the trigger data.
- A repeated `Idempotency-Key`, `webhook-id` or `X-GitHub-Delivery` header runs the automation once. Calls without one are separate events.
- Anyone holding the address can start the automation and choose its data. Keep "ask me on each run" for writes that matter.

## HTTP request step

A step can call a public HTTPS API with `GET`, `POST`, `PUT` or `PATCH`. `DELETE` is not offered, because automations never run destructive actions.

- Anything other than `GET` needs the same explicit consent as an app write.
- The host must be typed as fixed text. Variables may fill the path, query and body, and are URL-encoded in the URL.
- Private and reserved addresses and redirects are refused. Responses are limited to 256 KB and 30 seconds.
- An API key is saved encrypted for one host, sent only to that host, never returned by ActionBridge and removed from responses before they are stored.
