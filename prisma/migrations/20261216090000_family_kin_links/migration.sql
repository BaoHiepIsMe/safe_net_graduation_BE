-- Kinship links between members of one family (docs/family_kinship_plan.md,
-- section 3.3). The app derives "what is M to me" for every viewer from these
-- rows; family_label stays only as a fallback for older apps. Forward-only:
-- one new table, no change to existing rows.
CREATE TABLE "public"."family_kin_links" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "family_id" UUID NOT NULL,
  "from_member_id" UUID NOT NULL,
  "to_member_id" UUID NOT NULL,
  "kind" VARCHAR(20) NOT NULL,
  "variant" VARCHAR(20),
  "spouse_status" VARCHAR(20),
  "older_member_id" UUID,
  "half_sibling" BOOLEAN NOT NULL DEFAULT false,
  "declared_code" VARCHAR(50),
  "status" VARCHAR(20) NOT NULL DEFAULT 'pending',
  "replaces_link_id" UUID,
  "created_by" UUID,
  "confirmed_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "confirmed_at" TIMESTAMPTZ(6),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "family_kin_links_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "family_kin_links_family_id_fkey"
    FOREIGN KEY ("family_id") REFERENCES "public"."families"("id")
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "family_kin_links_from_member_id_fkey"
    FOREIGN KEY ("from_member_id") REFERENCES "public"."family_members"("id")
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "family_kin_links_to_member_id_fkey"
    FOREIGN KEY ("to_member_id") REFERENCES "public"."family_members"("id")
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "family_kin_links_replaces_link_id_fkey"
    FOREIGN KEY ("replaces_link_id") REFERENCES "public"."family_kin_links"("id")
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "family_kin_links_created_by_fkey"
    FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id")
    ON DELETE SET NULL ON UPDATE NO ACTION,
  CONSTRAINT "family_kin_links_confirmed_by_fkey"
    FOREIGN KEY ("confirmed_by") REFERENCES "public"."profiles"("id")
    ON DELETE SET NULL ON UPDATE NO ACTION,
  CONSTRAINT "family_kin_links_not_self_check"
    CHECK ("from_member_id" <> "to_member_id"),
  CONSTRAINT "family_kin_links_kind_check"
    CHECK ("kind" IN ('parent', 'spouse', 'sibling', 'declared', 'removal')),
  CONSTRAINT "family_kin_links_status_check"
    CHECK ("status" IN ('pending', 'confirmed', 'replaced')),
  -- Two-way kinds are stored once, smaller member id first.
  CONSTRAINT "family_kin_links_symmetric_order_check"
    CHECK ("kind" NOT IN ('spouse', 'sibling') OR "from_member_id" < "to_member_id"),
  CONSTRAINT "family_kin_links_variant_check"
    CHECK (("kind" = 'parent') = ("variant" IS NOT NULL)
       AND ("variant" IS NULL OR "variant" IN ('birth', 'step', 'adoptive'))),
  CONSTRAINT "family_kin_links_spouse_status_check"
    CHECK (("kind" = 'spouse') = ("spouse_status" IS NOT NULL)
       AND ("spouse_status" IS NULL OR "spouse_status" IN ('current', 'former'))),
  CONSTRAINT "family_kin_links_older_check"
    CHECK ("older_member_id" IS NULL
       OR ("kind" = 'sibling' AND "older_member_id" IN ("from_member_id", "to_member_id"))),
  CONSTRAINT "family_kin_links_half_check"
    CHECK ("half_sibling" = false OR "kind" = 'sibling'),
  CONSTRAINT "family_kin_links_declared_check"
    CHECK (("kind" = 'declared') = ("declared_code" IS NOT NULL)),
  -- A removal is only ever a pending proposal against a confirmed link.
  CONSTRAINT "family_kin_links_removal_check"
    CHECK ("kind" <> 'removal' OR ("status" = 'pending' AND "replaces_link_id" IS NOT NULL)),
  CONSTRAINT "family_kin_links_confirmed_check"
    CHECK (("status" = 'pending') = ("confirmed_at" IS NULL))
);

-- At most one link in force and one pending proposal per pair of members.
CREATE UNIQUE INDEX "family_kin_links_one_confirmed_key"
  ON "public"."family_kin_links"(
    "family_id",
    LEAST("from_member_id", "to_member_id"),
    GREATEST("from_member_id", "to_member_id")
  )
  WHERE "status" = 'confirmed';

CREATE UNIQUE INDEX "family_kin_links_one_pending_key"
  ON "public"."family_kin_links"(
    "family_id",
    LEAST("from_member_id", "to_member_id"),
    GREATEST("from_member_id", "to_member_id")
  )
  WHERE "status" = 'pending';

CREATE INDEX "idx_family_kin_links_family_status"
  ON "public"."family_kin_links"("family_id", "status");
CREATE INDEX "idx_family_kin_links_from"
  ON "public"."family_kin_links"("from_member_id");
CREATE INDEX "idx_family_kin_links_to"
  ON "public"."family_kin_links"("to_member_id");

-- Backend-only table, like the other server-managed tables.
ALTER TABLE "public"."family_kin_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."family_kin_links" FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "public"."family_kin_links" FROM anon, authenticated;
