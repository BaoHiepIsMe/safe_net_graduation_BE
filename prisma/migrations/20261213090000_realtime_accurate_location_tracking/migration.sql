-- Add primary tracking device flag on devices (at most one active primary
-- device per user) and speed/heading telemetry on current_locations.
-- Forward-only and non-destructive.

ALTER TABLE "public"."devices"
  ADD COLUMN "is_primary_tracking" BOOLEAN NOT NULL DEFAULT false;

-- Backfill: promote the most recently seen active device per user to primary.
WITH ranked_active AS (
  SELECT
    "id",
    ROW_NUMBER() OVER (
      PARTITION BY "user_id"
      ORDER BY "last_seen_at" DESC, "updated_at" DESC, "id" DESC
    ) AS rn
  FROM "public"."devices"
  WHERE "is_active" = true
)
UPDATE "public"."devices" d
SET "is_primary_tracking" = true
FROM ranked_active r
WHERE d."id" = r."id" AND r.rn = 1;

CREATE UNIQUE INDEX "idx_devices_one_primary_per_user"
  ON "public"."devices" ("user_id")
  WHERE ("is_active" = true AND "is_primary_tracking" = true);

ALTER TABLE "public"."current_locations"
  ADD COLUMN "speed" DOUBLE PRECISION,
  ADD COLUMN "heading" DOUBLE PRECISION;

-- Backfill speed/heading from the linked source location row.
UPDATE "public"."current_locations" c
SET
  "speed" = l."speed",
  "heading" = l."heading"
FROM "public"."locations" l
WHERE c."location_id" = l."id";

ALTER TABLE "public"."current_locations"
  ADD CONSTRAINT "current_locations_speed_nonnegative"
    CHECK ("speed" IS NULL OR "speed" >= 0),
  ADD CONSTRAINT "current_locations_heading_range"
    CHECK ("heading" IS NULL OR ("heading" >= 0 AND "heading" < 360));
