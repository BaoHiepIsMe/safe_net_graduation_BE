-- Keep the "shape" of a USSD balance reply that neither the patterns nor
-- the AI could read: every digit masked as '#', whitespace collapsed, at
-- most 160 characters. It is reviewed by hand to add new patterns; the raw
-- reply is never stored or logged. The table stays backend-only (RLS on,
-- no grants), so no policy changes here.
ALTER TABLE "public"."sim_balance_checks"
  ADD COLUMN "ussd_shape" VARCHAR(160);

ALTER TABLE "public"."sim_balance_checks"
  ADD CONSTRAINT "sim_balance_checks_ussd_shape_check"
    CHECK ("ussd_shape" IS NULL
        OR ("status" = 'failed' AND "ussd_shape" !~ '[0-9]'));
