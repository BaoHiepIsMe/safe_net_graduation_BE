-- Messenger parity Wave 3 (8.1): private chat-media Storage bucket and image/audio message support.

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'chat-media',
  'chat-media',
  false,
  10485760,
  ARRAY[
    'image/jpeg',
    'image/png',
    'image/webp',
    'audio/mp4',
    'audio/m4a',
    'audio/aac',
    'audio/mpeg',
    'audio/ogg'
  ]
)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE "public"."messages"
  ADD COLUMN IF NOT EXISTS "media_duration_ms" INTEGER;

ALTER TABLE "public"."messages"
  DROP CONSTRAINT IF EXISTS "messages_type_check",
  DROP CONSTRAINT IF EXISTS "messages_media_deferred_check",
  ADD CONSTRAINT "messages_type_check"
    CHECK ("message_type" IN ('text', 'call', 'image', 'audio')),
  ADD CONSTRAINT "messages_media_check"
    CHECK (("message_type" IN ('image', 'audio')
            AND "media_url" IS NOT NULL
            AND length(btrim("media_url")) > 0)
        OR ("message_type" NOT IN ('image', 'audio')
            AND "media_url" IS NULL)),
  ADD CONSTRAINT "messages_media_duration_check"
    CHECK ("media_duration_ms" IS NULL
        OR ("media_duration_ms" >= 0 AND "media_duration_ms" <= 120000));
