BEGIN;

ALTER TABLE "public"."conversation_members"
  ADD COLUMN "history_cleared_at" TIMESTAMPTZ(6);

ALTER TABLE "public"."messages"
  DROP CONSTRAINT "messages_type_check",
  ADD CONSTRAINT "messages_type_check"
    CHECK ("message_type" IN ('text', 'call', 'image', 'audio', 'location', 'system')),
  ADD CONSTRAINT "messages_membership_event_check"
    CHECK ("message_type" <> 'system' OR (
      "content" IN ('member_added', 'member_left')
      AND "deleted_at" IS NULL AND "reply_to_message_id" IS NULL
    ));

COMMIT;
