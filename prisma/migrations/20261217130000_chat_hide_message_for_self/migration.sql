BEGIN;

ALTER TABLE "public"."conversation_members"
  ADD COLUMN "hidden_message_version" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "public"."conversation_message_hides" (
  "user_id" UUID NOT NULL REFERENCES "public"."profiles"("id") ON DELETE CASCADE,
  "message_id" UUID NOT NULL REFERENCES "public"."messages"("id") ON DELETE CASCADE,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "message_id")
);

CREATE INDEX "conversation_message_hides_message_idx"
  ON "public"."conversation_message_hides" ("message_id");

ALTER TABLE "public"."conversation_message_hides" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "public"."conversation_message_hides" FROM anon, authenticated;

COMMIT;
