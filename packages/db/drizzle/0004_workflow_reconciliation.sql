ALTER TABLE "workflow_runs" ADD COLUMN IF NOT EXISTS "heartbeat_at" timestamptz;
ALTER TABLE "workflow_runs" ADD COLUMN IF NOT EXISTS "reconciled_at" timestamptz;
ALTER TABLE "workflow_runs" ADD COLUMN IF NOT EXISTS "reconciliation_note" text;
