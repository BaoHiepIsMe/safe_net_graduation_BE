-- Messenger parity Wave 3 (9.1): message replies, reactions, and soft-delete unsend.

ALTER TABLE "public"."messages"
  ADD COLUMN IF NOT EXISTS "reply_to_message_id" UUID,
  ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ(6);

ALTER TABLE "public"."messages"
  ADD CONSTRAINT "messages_reply_to_message_id_fkey"
    FOREIGN KEY ("reply_to_message_id") REFERENCES "public"."messages"("id")
    ON DELETE SET NULL ON UPDATE NO ACTION;

CREATE INDEX IF NOT EXISTS "idx_messages_reply_to"
  ON "public"."messages"("reply_to_message_id");

CREATE TABLE IF NOT EXISTS "public"."message_reactions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "message_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "emoji" VARCHAR(16) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "message_reactions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "message_reactions_message_id_fkey"
    FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id")
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "message_reactions_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "message_reactions_emoji_check"
    CHECK ("emoji" IN ('❤️', '😆', '😮', '😢', '😡', '👍'))
);

CREATE UNIQUE INDEX IF NOT EXISTS "message_reactions_message_user_key"
  ON "public"."message_reactions"("message_id", "user_id");

CREATE INDEX IF NOT EXISTS "idx_message_reactions_message"
  ON "public"."message_reactions"("message_id");

ALTER TABLE "public"."message_reactions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."message_reactions" FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "public"."message_reactions" FROM anon, authenticated;
