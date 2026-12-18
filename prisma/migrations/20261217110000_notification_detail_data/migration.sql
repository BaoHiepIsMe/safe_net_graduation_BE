-- Add display context; preserve all existing SOS and notification state rules.
ALTER TABLE "public"."family_kin_links"
  ADD COLUMN "note" VARCHAR(500);
ALTER TABLE "public"."sim_balance_checks"
  ADD COLUMN "checked_at" TIMESTAMPTZ(6),
  ADD COLUMN "sim_slot" SMALLINT,
  ADD COLUMN "carrier_name" VARCHAR(64),
  ADD COLUMN "ussd_code" VARCHAR(20),
  ADD CONSTRAINT "sim_balance_checks_slot_range" CHECK ("sim_slot" BETWEEN 0 AND 7);
-- No backfill: the original check time/carrier cannot be recovered reliably.
