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
