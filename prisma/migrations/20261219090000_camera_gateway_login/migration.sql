-- The login the camera gateway signs in to a gateway camera with. The app
-- sends it once while setting the camera up on the home Wi-Fi. Only the
-- sealed form is stored (AES-256-GCM, key in CAMERA_CREDENTIAL_KEY, bound to
-- the camera id); the username is kept apart so the API can say a login is
-- on file without opening the seal. Removing the camera clears both.

ALTER TABLE "public"."cameras"
  ADD COLUMN IF NOT EXISTS "gateway_username" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "gateway_secret" TEXT;

ALTER TABLE "public"."cameras"
  DROP CONSTRAINT IF EXISTS "cameras_gateway_login_check",
  ADD CONSTRAINT "cameras_gateway_login_check"
    CHECK (("gateway_username" IS NULL) = ("gateway_secret" IS NULL)
       AND ("gateway_secret" IS NULL OR "gateway_secret" LIKE 'v1.%'));
