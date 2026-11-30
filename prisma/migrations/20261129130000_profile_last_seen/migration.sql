-- Messenger parity Wave 3 (10.1): persist last_seen_at on profiles for user presence.

ALTER TABLE "public"."profiles"
  ADD COLUMN IF NOT EXISTS "last_seen_at" TIMESTAMPTZ(6);
