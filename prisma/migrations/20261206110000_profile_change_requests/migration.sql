-- Date-of-birth changes that cross the 18-year line wait for a care manager
-- (docs/technical-debt-plan.md, item 26). Forward-only: one new table and
-- notification source checks.
CREATE TABLE "public"."profile_change_requests" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "field" VARCHAR(30) NOT NULL DEFAULT 'date_of_birth',
  "requested_date_of_birth" DATE,
  "previous_date_of_birth" DATE,
  "status" VARCHAR(20) NOT NULL DEFAULT 'pending',
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "decided_by" UUID,
  "decided_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "profile_change_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "profile_change_requests_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id")
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "profile_change_requests_decided_by_fkey"
    FOREIGN KEY ("decided_by") REFERENCES "public"."profiles"("id")
    ON DELETE SET NULL ON UPDATE NO ACTION,
  CONSTRAINT "profile_change_requests_field_check" CHECK ("field" = 'date_of_birth'),
  CONSTRAINT "profile_change_requests_status_check"
    CHECK ("status" IN ('pending', 'approved', 'rejected', 'cancelled')),
  CONSTRAINT "profile_change_requests_decision_check"
    CHECK (("status" IN ('approved', 'rejected')) = ("decided_at" IS NOT NULL))
);

CREATE INDEX "idx_profile_change_requests_user_status"
  ON "public"."profile_change_requests"("user_id", "status");

-- At most one open request per user.
CREATE UNIQUE INDEX "profile_change_requests_one_pending_key"
  ON "public"."profile_change_requests"("user_id")
  WHERE "status" = 'pending';

ALTER TABLE "public"."notifications"
  ADD CONSTRAINT "notifications_dob_change_source_check"
    CHECK ("notification_type" NOT IN ('dob_change_requested', 'dob_change_decided')
       OR ("related_table" = 'profile_change_request' AND "related_id" IS NOT NULL));

-- Backend-only table, like the other server-managed tables.
ALTER TABLE "public"."profile_change_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."profile_change_requests" FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "public"."profile_change_requests" FROM anon, authenticated;
