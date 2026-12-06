-- SOS and fall alerts over several channels (docs/sos-multichannel-alerts-plan.md).
-- Forward-only: adds columns and tables, never rewrites or drops data.

-- 1. sos_events: when the person pressed SOS (phone clock, may be long before
--    the server received it), a "latest location" the actor may refine while
--    the incident is active (the trigger snapshot stays immutable), and who
--    acknowledged it ("Đã nhận, đang xử lý").
ALTER TABLE "public"."sos_events"
  ADD COLUMN "pressed_at" TIMESTAMPTZ(6),
  ADD COLUMN "latest_latitude" DECIMAL(10, 7),
  ADD COLUMN "latest_longitude" DECIMAL(10, 7),
  ADD COLUMN "latest_accuracy" DOUBLE PRECISION,
  ADD COLUMN "latest_recorded_at" TIMESTAMPTZ(6),
  ADD CONSTRAINT "sos_events_pressed_at_check"
    CHECK ("pressed_at" IS NULL OR "pressed_at" <= "triggered_at" + INTERVAL '5 minutes'),
  ADD CONSTRAINT "sos_events_latest_location_check"
    CHECK (
      ("latest_latitude" IS NULL AND "latest_longitude" IS NULL
        AND "latest_accuracy" IS NULL AND "latest_recorded_at" IS NULL)
      OR ("latest_latitude" BETWEEN -90 AND 90
        AND "latest_longitude" BETWEEN -180 AND 180
        AND ("latest_accuracy" IS NULL OR "latest_accuracy" >= 0)
        AND "latest_recorded_at" IS NOT NULL)
    );

CREATE OR REPLACE FUNCTION "public"."enforce_sos_event_update"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF OLD."actor_user_id" IS DISTINCT FROM NEW."actor_user_id"
     OR OLD."client_request_id" IS DISTINCT FROM NEW."client_request_id"
     OR OLD."request_fingerprint" IS DISTINCT FROM NEW."request_fingerprint"
     OR OLD."family_id" IS DISTINCT FROM NEW."family_id"
     OR OLD."member_id" IS DISTINCT FROM NEW."member_id"
     OR OLD."source_device_id" IS DISTINCT FROM NEW."source_device_id"
     OR OLD."source_location_id" IS DISTINCT FROM NEW."source_location_id"
     OR OLD."latitude" IS DISTINCT FROM NEW."latitude"
     OR OLD."longitude" IS DISTINCT FROM NEW."longitude"
     OR OLD."location_accuracy" IS DISTINCT FROM NEW."location_accuracy"
     OR OLD."location_recorded_at" IS DISTINCT FROM NEW."location_recorded_at"
     OR OLD."triggered_at" IS DISTINCT FROM NEW."triggered_at"
     OR OLD."pressed_at" IS DISTINCT FROM NEW."pressed_at"
     OR OLD."note" IS DISTINCT FROM NEW."note" THEN
    RAISE EXCEPTION 'SOS incident provenance and location snapshot are immutable'
      USING ERRCODE = '23514';
  END IF;

  IF OLD."status" <> NEW."status"
     AND NOT (OLD."status" = 'active' AND NEW."status" IN ('resolved', 'cancelled')) THEN
    RAISE EXCEPTION 'invalid SOS state transition' USING ERRCODE = '23514';
  END IF;

  -- The latest location only moves forward in time, and only while active.
  IF (OLD."latest_latitude", OLD."latest_longitude", OLD."latest_accuracy", OLD."latest_recorded_at")
     IS DISTINCT FROM
     (NEW."latest_latitude", NEW."latest_longitude", NEW."latest_accuracy", NEW."latest_recorded_at") THEN
    IF OLD."status" <> 'active'
       OR NEW."latest_recorded_at" IS NULL
       OR NEW."latest_recorded_at" <= COALESCE(
            OLD."latest_recorded_at", OLD."location_recorded_at", '-infinity'::timestamptz) THEN
      RAISE EXCEPTION 'SOS latest location must be newer and the incident active'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  -- Acknowledged once, while active; never cleared or reassigned.
  IF (OLD."handled_by", OLD."handled_at") IS DISTINCT FROM (NEW."handled_by", NEW."handled_at") THEN
    IF OLD."handled_by" IS NOT NULL OR OLD."status" <> 'active'
       OR NEW."handled_by" IS NULL OR NEW."handled_at" IS NULL THEN
      RAISE EXCEPTION 'SOS acknowledgement is set once while active'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION "public"."enforce_sos_event_update"() FROM PUBLIC, anon, authenticated;

-- 2. sos_dispatches: what the victim's phone did over its own SIM (SMS and
--    calls), reported once it has internet. One row per (event, channel,
--    kind, phone, round); a later report of the same attempt updates it.
CREATE TABLE "public"."sos_dispatches" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "sos_event_id" UUID NOT NULL,
  "channel" VARCHAR(10) NOT NULL,
  "kind" VARCHAR(20) NOT NULL DEFAULT 'alert',
  "round" SMALLINT NOT NULL DEFAULT 1,
  "phone" VARCHAR(20) NOT NULL,
  "target_user_id" UUID,
  "sos_contact_id" UUID,
  "sim_slot" SMALLINT,
  "status" VARCHAR(20) NOT NULL,
  "error_category" VARCHAR(40),
  "attempted_at" TIMESTAMPTZ(6) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sos_dispatches_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sos_dispatches_sos_event_id_fkey"
    FOREIGN KEY ("sos_event_id") REFERENCES "public"."sos_events"("id")
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "sos_dispatches_target_user_id_fkey"
    FOREIGN KEY ("target_user_id") REFERENCES "public"."profiles"("id")
    ON DELETE SET NULL ON UPDATE NO ACTION,
  CONSTRAINT "sos_dispatches_sos_contact_id_fkey"
    FOREIGN KEY ("sos_contact_id") REFERENCES "public"."sos_contacts"("id")
    ON DELETE SET NULL ON UPDATE NO ACTION,
  CONSTRAINT "sos_dispatches_channel_check" CHECK ("channel" IN ('sms', 'call')),
  CONSTRAINT "sos_dispatches_kind_check" CHECK ("kind" IN ('alert', 'location', 'safe')),
  CONSTRAINT "sos_dispatches_round_check" CHECK ("round" BETWEEN 1 AND 3),
  CONSTRAINT "sos_dispatches_phone_format_check" CHECK ("phone" ~ '^\+?[1-9][0-9]{7,14}$'),
  CONSTRAINT "sos_dispatches_sim_slot_check" CHECK ("sim_slot" IS NULL OR "sim_slot" BETWEEN 0 AND 3),
  CONSTRAINT "sos_dispatches_status_check"
    CHECK (("channel" = 'sms' AND "status" IN ('sent', 'failed'))
        OR ("channel" = 'call' AND "status" IN ('called', 'call_short', 'failed'))),
  CONSTRAINT "sos_dispatches_attempt_key"
    UNIQUE ("sos_event_id", "channel", "kind", "phone", "round")
);

CREATE INDEX "idx_sos_dispatches_event" ON "public"."sos_dispatches"("sos_event_id", "attempted_at");

-- 3. notifications: when the recipient's phone actually received it.
ALTER TABLE "public"."notifications"
  ADD COLUMN "received_at" TIMESTAMPTZ(6);

-- 4. sim_balance_checks: the daily morning prepaid balance read on the phone.
CREATE TABLE "public"."sim_balance_checks" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "device_id" UUID,
  "checked_on" DATE NOT NULL,
  "status" VARCHAR(20) NOT NULL,
  "balance_vnd" INTEGER,
  "source" VARCHAR(10),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sim_balance_checks_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sim_balance_checks_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id")
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "sim_balance_checks_device_id_fkey"
    FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id")
    ON DELETE SET NULL ON UPDATE NO ACTION,
  CONSTRAINT "sim_balance_checks_status_check" CHECK ("status" IN ('ok', 'low', 'failed')),
  CONSTRAINT "sim_balance_checks_balance_check"
    CHECK (("status" = 'failed' AND "balance_vnd" IS NULL)
        OR ("status" IN ('ok', 'low') AND "balance_vnd" IS NOT NULL AND "balance_vnd" >= 0)),
  CONSTRAINT "sim_balance_checks_source_check" CHECK ("source" IS NULL OR "source" IN ('regex', 'ai')),
  CONSTRAINT "sim_balance_checks_user_day_key" UNIQUE ("user_id", "checked_on")
);

-- 5. New notification kinds point at their own source row, so they never
--    collide with the sos_alert row of the same recipient and incident.
ALTER TABLE "public"."notifications"
  ADD CONSTRAINT "notifications_sos_sms_failed_source_check"
    CHECK ("notification_type" <> 'sos_sms_failed'
       OR ("related_table" = 'sos_dispatch' AND "related_id" IS NOT NULL)),
  ADD CONSTRAINT "notifications_sim_balance_source_check"
    CHECK ("notification_type" <> 'sim_balance_low'
       OR ("related_table" = 'sim_balance_check' AND "related_id" IS NOT NULL));

-- 6. Backend-only tables, like the other SOS tables.
ALTER TABLE "public"."sos_dispatches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."sos_dispatches" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public"."sim_balance_checks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."sim_balance_checks" FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE "public"."sos_dispatches" FROM anon, authenticated;
REVOKE ALL ON TABLE "public"."sim_balance_checks" FROM anon, authenticated;
