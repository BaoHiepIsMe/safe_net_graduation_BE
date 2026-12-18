-- Per-app daily limits on a managed child's phone (Figma 272-416).
-- Forward-only and additive: one new table, no existing data touched.

CREATE TABLE "public"."phone_app_limits" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "family_id" UUID NOT NULL,
  "member_id" UUID NOT NULL,
  "created_by" UUID NOT NULL,
  "app_package" VARCHAR(150) NOT NULL,
  "app_name" VARCHAR(100),
  "daily_limit_minutes" INTEGER,
  "lock_after" TIME(6),
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "phone_app_limits_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "phone_app_limits_family_id_fkey"
    FOREIGN KEY ("family_id") REFERENCES "public"."families"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "phone_app_limits_member_id_fkey"
    FOREIGN KEY ("member_id") REFERENCES "public"."family_members"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "phone_app_limits_created_by_fkey"
    FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "phone_app_limits_package_check"
    CHECK ("app_package" ~ '^[A-Za-z0-9][A-Za-z0-9._-]*$'
      AND length("app_package") BETWEEN 1 AND 150),
  CONSTRAINT "phone_app_limits_name_check"
    CHECK ("app_name" IS NULL OR length(btrim("app_name")) BETWEEN 1 AND 100),
  CONSTRAINT "phone_app_limits_daily_limit_check"
    CHECK ("daily_limit_minutes" IS NULL OR "daily_limit_minutes" BETWEEN 1 AND 1440),
  CONSTRAINT "phone_app_limits_configuration_check"
    CHECK ("daily_limit_minutes" IS NOT NULL OR "lock_after" IS NOT NULL)
);

CREATE UNIQUE INDEX "phone_app_limits_family_member_package_key"
  ON "public"."phone_app_limits"("family_id", "member_id", "app_package");
CREATE INDEX "idx_phone_app_limits_member_active"
  ON "public"."phone_app_limits"("member_id", "is_active");

-- Same binding as phone_rules: an accepted minor in an active family.
CREATE TRIGGER "trg_phone_app_limit_target_binding"
BEFORE INSERT OR UPDATE OF "family_id", "member_id"
ON "public"."phone_app_limits"
FOR EACH ROW EXECUTE FUNCTION "public"."enforce_phone_target_binding"();

ALTER TABLE "public"."phone_app_limits" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."phone_app_limits" FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "public"."phone_app_limits" FROM anon, authenticated;
