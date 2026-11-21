CREATE TABLE IF NOT EXISTS "users" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "email" text NOT NULL UNIQUE,
  "name" text NOT NULL,
  "password_hash" text NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "token_hash" text NOT NULL UNIQUE,
  "csrf_token" text NOT NULL,
  "user_agent" text,
  "ip_address" text,
  "expires_at" timestamptz NOT NULL,
  "last_seen_at" timestamptz DEFAULT now() NOT NULL,
  "revoked_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "sessions_user_id_idx" ON "sessions" ("user_id");

CREATE TABLE IF NOT EXISTS "provider_connections" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "provider" text NOT NULL,
  "auth_method" text NOT NULL,
  "status" text NOT NULL,
  "external_account_id" text,
  "external_account_name" text,
  "external_account_email" text,
  "scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "encrypted_access_token" text,
  "encrypted_refresh_token" text,
  "encryption_key_version" integer DEFAULT 1 NOT NULL,
  "token_expires_at" timestamptz,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "last_health_check_at" timestamptz,
  "last_error_code" text,
  "last_error_message" text,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "provider_connections_user_provider_idx" ON "provider_connections" ("user_id", "provider");
CREATE INDEX IF NOT EXISTS "provider_connections_user_idx" ON "provider_connections" ("user_id");

CREATE TABLE IF NOT EXISTS "oauth_states" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "provider" text NOT NULL,
  "state_hash" text NOT NULL UNIQUE,
  "code_verifier_encrypted" text NOT NULL,
  "requested_scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "redirect_path" text,
  "expires_at" timestamptz NOT NULL,
  "consumed_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "oauth_states_user_idx" ON "oauth_states" ("user_id");

CREATE TABLE IF NOT EXISTS "mcp_endpoints" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "slug" text NOT NULL UNIQUE,
  "name" text NOT NULL,
  "enabled" boolean DEFAULT true NOT NULL,
  "allowed_providers" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "require_approval_for_writes" boolean DEFAULT true NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "mcp_endpoints_user_idx" ON "mcp_endpoints" ("user_id");

CREATE TABLE IF NOT EXISTS "mcp_oauth_clients" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "client_id" text NOT NULL UNIQUE,
  "client_secret_hash" text,
  "client_name" text NOT NULL,
  "redirect_uris" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "grant_types" jsonb DEFAULT '["authorization_code"]'::jsonb NOT NULL,
  "scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "mcp_oauth_codes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "code_hash" text NOT NULL UNIQUE,
  "client_id" text NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "endpoint_id" uuid NOT NULL REFERENCES "mcp_endpoints"("id") ON DELETE CASCADE,
  "redirect_uri" text NOT NULL,
  "code_challenge" text NOT NULL,
  "code_challenge_method" text NOT NULL,
  "resource" text NOT NULL,
  "scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "expires_at" timestamptz NOT NULL,
  "consumed_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "mcp_oauth_codes_user_idx" ON "mcp_oauth_codes" ("user_id");

CREATE TABLE IF NOT EXISTS "mcp_access_tokens" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "endpoint_id" uuid NOT NULL REFERENCES "mcp_endpoints"("id") ON DELETE CASCADE,
  "client_id" text,
  "name" text NOT NULL,
  "token_prefix" text NOT NULL,
  "token_hash" text NOT NULL UNIQUE,
  "issuer" text NOT NULL,
  "audience" text NOT NULL,
  "scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "allowed_providers" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "expires_at" timestamptz,
  "revoked_at" timestamptz,
  "last_used_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "mcp_access_tokens_user_idx" ON "mcp_access_tokens" ("user_id");
CREATE INDEX IF NOT EXISTS "mcp_access_tokens_endpoint_idx" ON "mcp_access_tokens" ("endpoint_id");

CREATE TABLE IF NOT EXISTS "tool_policies" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "endpoint_id" uuid NOT NULL REFERENCES "mcp_endpoints"("id") ON DELETE CASCADE,
  "provider" text NOT NULL,
  "tool_name" text NOT NULL,
  "enabled" boolean DEFAULT false NOT NULL,
  "require_approval" boolean DEFAULT false NOT NULL,
  "max_calls_per_minute" integer DEFAULT 30 NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "tool_policies_endpoint_tool_idx" ON "tool_policies" ("endpoint_id", "tool_name");
CREATE INDEX IF NOT EXISTS "tool_policies_user_idx" ON "tool_policies" ("user_id");

CREATE TABLE IF NOT EXISTS "action_approvals" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "endpoint_id" uuid REFERENCES "mcp_endpoints"("id") ON DELETE SET NULL,
  "provider" text NOT NULL,
  "tool_name" text NOT NULL,
  "risk_level" text NOT NULL,
  "arguments_hash" text NOT NULL,
  "arguments_preview" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "summary" text NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "requested_by_source" text NOT NULL,
  "mcp_token_id" uuid REFERENCES "mcp_access_tokens"("id") ON DELETE SET NULL,
  "expires_at" timestamptz NOT NULL,
  "decided_at" timestamptz,
  "consumed_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "action_approvals_user_status_idx" ON "action_approvals" ("user_id", "status");
CREATE INDEX IF NOT EXISTS "action_approvals_created_idx" ON "action_approvals" ("created_at");

CREATE TABLE IF NOT EXISTS "idempotency_keys" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "tool_name" text NOT NULL,
  "key_hash" text NOT NULL,
  "request_hash" text NOT NULL,
  "response_status" integer NOT NULL,
  "response_payload" jsonb NOT NULL,
  "expires_at" timestamptz NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "idempotency_keys_user_tool_key_idx" ON "idempotency_keys" ("user_id", "tool_name", "key_hash");

CREATE TABLE IF NOT EXISTS "execution_logs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "source" text NOT NULL,
  "endpoint_id" uuid REFERENCES "mcp_endpoints"("id") ON DELETE SET NULL,
  "mcp_token_id" uuid REFERENCES "mcp_access_tokens"("id") ON DELETE SET NULL,
  "workflow_run_id" uuid,
  "provider" text NOT NULL,
  "tool_name" text NOT NULL,
  "action_type" text NOT NULL,
  "status" text NOT NULL,
  "duration_ms" integer NOT NULL,
  "request_summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "response_summary" jsonb,
  "error_code" text,
  "safe_error_message" text,
  "internal_error_details" jsonb,
  "approval_id" uuid,
  "correlation_id" text NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "execution_logs_user_created_idx" ON "execution_logs" ("user_id", "created_at");
CREATE INDEX IF NOT EXISTS "execution_logs_provider_status_idx" ON "execution_logs" ("provider", "status");

CREATE TABLE IF NOT EXISTS "workflows" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "description" text DEFAULT '' NOT NULL,
  "enabled" boolean DEFAULT true NOT NULL,
  "paused" boolean DEFAULT false NOT NULL,
  "trigger_type" text NOT NULL,
  "trigger_config" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "retry_policy" jsonb DEFAULT '{"maxAttempts":3,"backoffMs":1000,"backoffType":"exponential"}'::jsonb NOT NULL,
  "last_run_at" timestamptz,
  "next_run_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "workflows_user_idx" ON "workflows" ("user_id");

CREATE TABLE IF NOT EXISTS "workflow_runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workflow_id" uuid NOT NULL REFERENCES "workflows"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "trigger_source" text NOT NULL,
  "trigger_event_id" text,
  "trigger_payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "status" text NOT NULL,
  "attempt" integer DEFAULT 1 NOT NULL,
  "started_at" timestamptz,
  "finished_at" timestamptz,
  "error_message" text,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "workflow_runs_workflow_idx" ON "workflow_runs" ("workflow_id", "created_at");
CREATE INDEX IF NOT EXISTS "workflow_runs_user_idx" ON "workflow_runs" ("user_id");

CREATE TABLE IF NOT EXISTS "workflow_step_runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workflow_run_id" uuid NOT NULL REFERENCES "workflow_runs"("id") ON DELETE CASCADE,
  "step_id" text NOT NULL,
  "step_index" integer NOT NULL,
  "step_type" text NOT NULL,
  "status" text NOT NULL,
  "attempt" integer DEFAULT 1 NOT NULL,
  "idempotency_key" text NOT NULL,
  "input_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "output_snapshot" jsonb,
  "error_message" text,
  "duration_ms" integer,
  "started_at" timestamptz DEFAULT now() NOT NULL,
  "finished_at" timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS "workflow_step_runs_run_step_idx" ON "workflow_step_runs" ("workflow_run_id", "step_id");
