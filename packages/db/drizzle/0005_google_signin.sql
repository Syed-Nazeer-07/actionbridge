ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "google_subject" text;
CREATE UNIQUE INDEX IF NOT EXISTS "users_google_subject_unique" ON "users" ("google_subject");
CREATE TABLE IF NOT EXISTS "google_signin_states" (
  "state_hash" text PRIMARY KEY NOT NULL,
  "browser_hash" text NOT NULL,
  "envelope" text NOT NULL,
  "expires_at" timestamptz NOT NULL
);
