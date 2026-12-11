-- Cameras that connect out to the SafeNet camera gateway (Dahua Auto
-- Register), the family members each camera watches, and falls the camera
-- AI reports. Forward-only; existing rows and the backend-only RLS posture
-- are kept. No camera password is stored anywhere in this database.

-- How the camera reaches SafeNet. `generic`: the earlier manual stream
-- address. `dahua`: the camera registers with the gateway under
-- `register_device_id`, which SafeNet issues while pairing.
ALTER TABLE "public"."cameras"
  ADD COLUMN "vendor" VARCHAR(20) NOT NULL DEFAULT 'generic',
  ADD COLUMN "register_device_id" VARCHAR(40),
  ADD COLUMN "serial_number" VARCHAR(64),
  ADD COLUMN "model" VARCHAR(64),
  ADD COLUMN "connection_status" VARCHAR(20),
  ADD COLUMN "pairing_expires_at" TIMESTAMPTZ(6);

ALTER TABLE "public"."cameras"
  ADD CONSTRAINT "cameras_vendor_check"
    CHECK ("vendor" IN ('generic', 'dahua')),
  ADD CONSTRAINT "cameras_connection_status_check"
    CHECK ("connection_status" IS NULL
        OR "connection_status" IN ('pending', 'online', 'offline')),
  -- A gateway camera always has its device id and a connection status; a
  -- generic camera has neither.
  ADD CONSTRAINT "cameras_gateway_fields_check"
    CHECK (("vendor" = 'dahua'
            AND "register_device_id" IS NOT NULL
            AND "connection_status" IS NOT NULL)
        OR ("vendor" = 'generic'
            AND "register_device_id" IS NULL
            AND "connection_status" IS NULL)),
  ADD CONSTRAINT "cameras_register_device_id_check"
    CHECK ("register_device_id" IS NULL
        OR "register_device_id" ~ '^[A-Za-z0-9-]{8,40}$');

CREATE UNIQUE INDEX "cameras_register_device_id_key"
  ON "public"."cameras"("register_device_id");

-- The members a camera watches (at most 5, enforced by the backend under a
-- per-camera lock). Removed with the camera or the membership.
CREATE TABLE "public"."camera_monitored_members" (
  "camera_id" UUID NOT NULL,
  "member_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "camera_monitored_members_pkey" PRIMARY KEY ("camera_id", "member_id"),
  CONSTRAINT "camera_monitored_members_camera_id_fkey"
    FOREIGN KEY ("camera_id") REFERENCES "public"."cameras"("id")
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "camera_monitored_members_member_id_fkey"
    FOREIGN KEY ("member_id") REFERENCES "public"."family_members"("id")
    ON DELETE CASCADE ON UPDATE NO ACTION
);

CREATE INDEX "idx_camera_monitored_members_member"
  ON "public"."camera_monitored_members"("member_id");

-- A camera only watches members of its own family.
CREATE OR REPLACE FUNCTION "public"."enforce_camera_member_family"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM "public"."cameras" c
    JOIN "public"."family_members" m ON m."family_id" = c."family_id"
    WHERE c."id" = NEW."camera_id" AND m."id" = NEW."member_id"
  ) THEN
    RAISE EXCEPTION 'camera and member belong to different families'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_camera_monitored_members_family"
  BEFORE INSERT OR UPDATE ON "public"."camera_monitored_members"
  FOR EACH ROW EXECUTE FUNCTION "public"."enforce_camera_member_family"();

ALTER TABLE "public"."camera_monitored_members" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."camera_monitored_members" FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "public"."camera_monitored_members" FROM anon, authenticated;
REVOKE ALL ON FUNCTION "public"."enforce_camera_member_family"() FROM PUBLIC, anon, authenticated;

-- A camera watching several people cannot tell who fell: that fall has no
-- member until a care manager confirms one. Every other source still
-- names the member.
ALTER TABLE "public"."fall_events"
  ALTER COLUMN "member_id" DROP NOT NULL;

ALTER TABLE "public"."fall_events"
  ADD CONSTRAINT "fall_events_member_source_check"
    CHECK ("member_id" IS NOT NULL OR "source_type" = 'camera');

-- The camera AI retries with the same request id; one row per camera fall.
CREATE UNIQUE INDEX "fall_events_camera_request_key"
  ON "public"."fall_events"("camera_id", "client_request_id");
