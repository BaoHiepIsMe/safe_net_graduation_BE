-- A phone reports each fall it detected once its countdown ended: either
-- the person said they were fine, or an SOS went out. One row per family
-- the person belongs to, made idempotent by the phone's request id.
ALTER TABLE "public"."fall_events"
  ADD COLUMN "client_request_id" UUID,
  ADD COLUMN "sos_client_request_id" UUID,
  ADD COLUMN "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now();

CREATE UNIQUE INDEX "fall_events_member_request_key"
  ON "public"."fall_events"("member_id", "client_request_id");

-- Existing rows (if any) are left unchecked; new rows must be known values.
ALTER TABLE "public"."fall_events"
  ADD CONSTRAINT "fall_events_source_type_check"
    CHECK ("source_type" IN ('phone', 'camera')) NOT VALID,
  ADD CONSTRAINT "fall_events_status_check"
    CHECK ("status" IN ('detected', 'confirmed_ok', 'sos_sent', 'resolved', 'false_alarm')) NOT VALID,
  ADD CONSTRAINT "fall_events_confidence_check"
    CHECK ("confidence_score" IS NULL OR ("confidence_score" >= 0 AND "confidence_score" <= 1)) NOT VALID;
