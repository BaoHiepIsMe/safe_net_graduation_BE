-- After pressing "Tôi ổn", the person may say the fall was a false alarm.
-- Kept apart from `status` (a care manager may still review the fall), set
-- once and never cleared. Only collected to tune the phone's detection
-- later; no threshold reads it. fall_events keeps its RLS and grants.
ALTER TABLE "public"."fall_events"
  ADD COLUMN "false_alarm_reported_at" TIMESTAMPTZ(6);

-- Only a fall the person confirmed OK can carry the answer; a fall that
-- sent an SOS (or is still open) never does.
ALTER TABLE "public"."fall_events"
  ADD CONSTRAINT "fall_events_false_alarm_check"
    CHECK ("false_alarm_reported_at" IS NULL
        OR ("status" NOT IN ('detected', 'sos_sent')
            AND "sos_client_request_id" IS NULL));
