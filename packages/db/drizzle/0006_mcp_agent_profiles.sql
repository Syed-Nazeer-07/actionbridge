-- Backward-compatible: existing credentials keep their existing permissions.
ALTER TABLE "mcp_access_tokens"
  ADD COLUMN IF NOT EXISTS "allowed_tools" jsonb,
  ADD COLUMN IF NOT EXISTS "max_calls_per_minute" integer,
  ADD COLUMN IF NOT EXISTS "rate_window_started_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "rate_window_count" integer NOT NULL DEFAULT 0;
