-- Per-type push switches ("Cài đặt thông báo"). A muted category still gets
-- the in-app notification; only the FCM push is skipped. Additive: the empty
-- default keeps every push as before.
ALTER TABLE "public"."user_settings"
  ADD COLUMN "muted_push_categories" VARCHAR(20)[] NOT NULL DEFAULT '{}';

ALTER TABLE "public"."user_settings"
  ADD CONSTRAINT "user_settings_muted_push_categories_check"
  CHECK (
    "muted_push_categories" <@ ARRAY[
      'emergency', 'location', 'reminders', 'messages', 'system'
    ]::VARCHAR(20)[]
  );
