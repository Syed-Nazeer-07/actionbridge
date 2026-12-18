CREATE TABLE IF NOT EXISTS "github_webhook_subscriptions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workflow_id" uuid NOT NULL UNIQUE REFERENCES "workflows" ("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE,
  "repository_id" text NOT NULL,
  "repository_name" text NOT NULL,
  "encrypted_secret" text NOT NULL,
  "encryption_key_version" integer NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "last_verified_at" timestamptz
);
CREATE INDEX IF NOT EXISTS "github_webhook_subscriptions_user_idx" ON "github_webhook_subscriptions" ("user_id");
