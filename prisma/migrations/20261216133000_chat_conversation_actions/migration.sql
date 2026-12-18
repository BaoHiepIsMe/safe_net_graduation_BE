BEGIN;

ALTER TABLE "public"."conversations"
  ADD COLUMN "creator_user_id" UUID REFERENCES "public"."profiles"("id") ON DELETE SET NULL;

ALTER TABLE "public"."conversation_members"
  ADD COLUMN "pinned_at" TIMESTAMPTZ(6),
  ADD COLUMN "muted_until" TIMESTAMPTZ(6),
  ADD COLUMN "hidden_at" TIMESTAMPTZ(6),
  ADD COLUMN "is_group_admin" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "public"."messages"
  ADD COLUMN "edited_at" TIMESTAMPTZ(6),
  ADD COLUMN "is_forwarded" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "location_expires_at" TIMESTAMPTZ(6),
  ADD COLUMN "location_stopped_at" TIMESTAMPTZ(6),
  DROP CONSTRAINT "messages_type_check",
  ADD CONSTRAINT "messages_type_check"
    CHECK ("message_type" IN ('text', 'call', 'image', 'audio', 'location')),
  ADD CONSTRAINT "messages_location_window_check"
    CHECK (
      ("message_type" = 'location' AND "location_expires_at" IS NOT NULL
        AND "location_expires_at" > "created_at"
        AND "location_expires_at" <= "created_at" + INTERVAL '1 hour')
      OR
      ("message_type" <> 'location' AND "location_expires_at" IS NULL
        AND "location_stopped_at" IS NULL)
    ),
  ADD CONSTRAINT "messages_id_conversation_key" UNIQUE ("id", "conversation_id");

CREATE TABLE "public"."conversation_message_pins" (
  "conversation_id" UUID NOT NULL REFERENCES "public"."conversations"("id") ON DELETE CASCADE,
  "message_id" UUID NOT NULL UNIQUE,
  "slot" SMALLINT NOT NULL CONSTRAINT "chat_pins_slot_check" CHECK ("slot" BETWEEN 1 AND 3),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  PRIMARY KEY ("conversation_id", "slot"),
  CONSTRAINT "chat_pins_message_conversation_key" UNIQUE ("message_id", "conversation_id"),
  CONSTRAINT "chat_pins_message_fkey" FOREIGN KEY ("message_id", "conversation_id")
    REFERENCES "public"."messages"("id", "conversation_id") ON DELETE CASCADE
);

ALTER TABLE "public"."conversation_message_pins" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "public"."conversation_message_pins" FROM anon, authenticated;

COMMIT;
