-- Existing runs remain in their initial dispatch generation.
ALTER TABLE "workflow_runs" ADD COLUMN IF NOT EXISTS "dispatch_generation" integer NOT NULL DEFAULT 0;
ALTER TABLE "workflow_step_runs"
  ADD COLUMN IF NOT EXISTS "approval_hash" text,
  ADD COLUMN IF NOT EXISTS "approval_summary" text,
  ADD COLUMN IF NOT EXISTS "approval_expires_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "approval_decided_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "approval_consumed_at" timestamptz;
