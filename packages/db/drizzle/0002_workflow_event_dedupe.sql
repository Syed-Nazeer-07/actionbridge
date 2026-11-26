-- Fail safely on pre-existing duplicate event records; do not erase audit history.
CREATE UNIQUE INDEX IF NOT EXISTS "workflow_runs_event_unique_idx" ON "workflow_runs" ("workflow_id", "trigger_event_id");
