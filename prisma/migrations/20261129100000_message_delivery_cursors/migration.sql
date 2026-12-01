-- Messenger parity Wave 3 (7.1): per-member monotonic delivery cursor on conversation_members.

ALTER TABLE "public"."conversation_members"
  ADD COLUMN IF NOT EXISTS "last_delivered_message_id" UUID,
  ADD COLUMN IF NOT EXISTS "last_delivered_message_created_at" TIMESTAMPTZ(6);

ALTER TABLE "public"."conversation_members"
  ADD CONSTRAINT "conversation_members_delivered_cursor_pair_check"
    CHECK (("last_delivered_message_id" IS NULL
         AND "last_delivered_message_created_at" IS NULL)
       OR ("last_delivered_message_id" IS NOT NULL
         AND "last_delivered_message_created_at" IS NOT NULL)),
  ADD CONSTRAINT "conversation_members_last_delivered_message_id_fkey"
    FOREIGN KEY ("last_delivered_message_id") REFERENCES "public"."messages"("id")
    ON DELETE SET NULL ON UPDATE NO ACTION;

CREATE OR REPLACE FUNCTION "public"."enforce_conversation_delivered_cursor"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  cursor_conversation UUID;
  cursor_created_at TIMESTAMPTZ(6);
BEGIN
  IF NEW."last_delivered_message_id" IS NULL THEN RETURN NEW; END IF;
  SELECT "conversation_id", "created_at"
  INTO cursor_conversation, cursor_created_at
  FROM "public"."messages" WHERE "id" = NEW."last_delivered_message_id";
  IF cursor_conversation IS NULL OR cursor_conversation <> NEW."conversation_id"
     OR cursor_created_at <> NEW."last_delivered_message_created_at" THEN
    RAISE EXCEPTION 'Delivered cursor Message must belong to the Conversation';
  END IF;
  IF OLD."last_delivered_message_id" IS NOT NULL AND (
       NEW."last_delivered_message_created_at" < OLD."last_delivered_message_created_at"
       OR (NEW."last_delivered_message_created_at" = OLD."last_delivered_message_created_at"
         AND NEW."last_delivered_message_id"::text < OLD."last_delivered_message_id"::text)
  ) THEN
    RAISE EXCEPTION 'Conversation delivered cursor cannot regress';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_conversation_delivered_cursor"
BEFORE UPDATE OF "last_delivered_message_id", "last_delivered_message_created_at"
ON "public"."conversation_members"
FOR EACH ROW EXECUTE FUNCTION "public"."enforce_conversation_delivered_cursor"();

REVOKE ALL ON FUNCTION "public"."enforce_conversation_delivered_cursor"() FROM PUBLIC, anon, authenticated;
