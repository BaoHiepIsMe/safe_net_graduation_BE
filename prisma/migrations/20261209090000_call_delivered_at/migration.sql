-- When the callee's phone has received the ringing Call (it acknowledged the
-- realtime event or the push). The caller shows "waiting for the network"
-- until then, and "ringing" after. Set once, only while the Call rings; the
-- transition trigger does not touch it and call_logs keeps its RLS and grants.
ALTER TABLE "public"."call_logs"
  ADD COLUMN "delivered_at" TIMESTAMPTZ(6);

ALTER TABLE "public"."call_logs"
  ADD CONSTRAINT "call_logs_delivered_check"
    CHECK ("delivered_at" IS NULL OR "delivered_at" >= "started_at");
