-- Set when the owner of an address proves it by following an emailed link.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "email_verified_at" timestamptz;
