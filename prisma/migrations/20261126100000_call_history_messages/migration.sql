-- Messenger parity Wave 1: link call history system messages to call_logs and persist call duration_seconds.

ALTER TABLE "public"."call_logs"
  DROP CONSTRAINT IF EXISTS "call_logs_duration_deferred_check",
  ADD CONSTRAINT "call_logs_duration_check"
    CHECK ("duration_seconds" IS NULL OR "duration_seconds" >= 0);

ALTER TABLE "public"."messages"
  ADD COLUMN IF NOT EXISTS "call_log_id" UUID;

ALTER TABLE "public"."messages"
  DROP CONSTRAINT IF EXISTS "messages_type_check",
  ADD CONSTRAINT "messages_type_check"
    CHECK ("message_type" IN ('text', 'call')),
  ADD CONSTRAINT "messages_call_log_id_fkey"
    FOREIGN KEY ("call_log_id") REFERENCES "public"."call_logs"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "messages_call_link_check"
    CHECK (("message_type" = 'call' AND "call_log_id" IS NOT NULL)
       OR ("message_type" <> 'call' AND "call_log_id" IS NULL));

CREATE UNIQUE INDEX IF NOT EXISTS "messages_call_log_id_key"
  ON "public"."messages"("call_log_id");

CREATE OR REPLACE FUNCTION "public"."enforce_message_sender"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW."message_type" = 'call' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM "public"."call_logs" c
      WHERE c."id" = NEW."call_log_id"
        AND c."conversation_id" = NEW."conversation_id"
        AND c."caller_id" = NEW."sender_id"
    ) THEN
      RAISE EXCEPTION 'Call message must reference a matching CallLog';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM "public"."conversation_members" cm
    JOIN "public"."conversations" c ON c."id" = cm."conversation_id"
    JOIN "public"."family_members" fm
      ON fm."family_id" = c."family_id" AND fm."user_id" = cm."user_id"
    JOIN "public"."families" f ON f."id" = c."family_id"
    WHERE cm."conversation_id" = NEW."conversation_id"
      AND cm."user_id" = NEW."sender_id" AND cm."is_active"
      AND fm."status" = 'accepted' AND f."status" = 'active'
  ) THEN
    RAISE EXCEPTION 'Message sender is not currently authorized';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION "public"."enforce_message_sender"() FROM PUBLIC, anon, authenticated;
