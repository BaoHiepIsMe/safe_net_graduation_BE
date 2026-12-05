-- Durable push retry (docs/technical-debt-plan.md, item 1). A pending
-- delivery waits until next_attempt_at for the retry sweep. A new row gets
-- two minutes for its inline attempt first, so a crash before that attempt
-- is still retried.
ALTER TABLE "public"."notification_deliveries"
  ADD COLUMN "next_attempt_at" TIMESTAMPTZ(6)
    DEFAULT (now() + '00:02:00'::interval);

-- Existing rows: pending ones are due now (the sweep drops those older than
-- a day), finished ones have no next attempt.
UPDATE "public"."notification_deliveries"
  SET "next_attempt_at" = CASE WHEN "status" = 'pending' THEN now() END;

ALTER TABLE "public"."notification_deliveries"
  ADD CONSTRAINT "notification_deliveries_next_attempt_check"
    CHECK ("status" = 'pending' OR "next_attempt_at" IS NULL);

CREATE INDEX "idx_notification_deliveries_due"
  ON "public"."notification_deliveries"("status", "next_attempt_at");
