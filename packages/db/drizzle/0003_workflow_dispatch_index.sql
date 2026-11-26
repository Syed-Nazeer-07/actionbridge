CREATE INDEX IF NOT EXISTS "workflow_runs_dispatch_idx" ON "workflow_runs" ("status", "id");
