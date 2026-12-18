-- Family screens from Figma (docs/family_gaps.md). Forward-only and additive:
-- new nullable or defaulted columns, and wider CHECK lists that still accept
-- every existing value. Nothing is renamed, dropped or rewritten.

-- 1. More relationship labels: grandparents by side, Cô / Chú / Bác and
--    in-laws. Older apps read an unknown label as "other".
ALTER TABLE "public"."family_members"
  DROP CONSTRAINT "family_members_label_supported",
  ADD CONSTRAINT "family_members_label_supported"
    CHECK ("family_label" IN (
      'father', 'mother', 'son', 'daughter',
      'grandfather', 'grandmother', 'caregiver', 'other',
      'husband', 'wife', 'brother', 'sister', 'grandchild',
      'paternal_grandfather', 'paternal_grandmother',
      'maternal_grandfather', 'maternal_grandmother',
      'uncle', 'aunt', 'elder_uncle',
      'son_in_law', 'daughter_in_law'
    ));

-- 2. Join requests: the requester's note and how they found the code.
ALTER TABLE "public"."family_members"
  ADD COLUMN "join_message" VARCHAR(300),
  ADD COLUMN "join_source" VARCHAR(20),
  ADD CONSTRAINT "family_members_join_source_supported"
    CHECK ("join_source" IS NULL OR "join_source" IN ('code', 'qr'));

-- 3. The family a user opens first, kept on the server (one per user).
ALTER TABLE "public"."family_members"
  ADD COLUMN "is_primary" BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX "family_members_one_primary_per_user"
  ON "public"."family_members" ("user_id") WHERE "is_primary";

-- 4. Finer manager permissions. NULL keeps today's behaviour (a care
--    manager has all four); false narrows one of them. They never grant
--    anything without can_manage_care.
ALTER TABLE "public"."family_members"
  ADD COLUMN "can_view_location" BOOLEAN,
  ADD COLUMN "receives_alerts" BOOLEAN,
  ADD COLUMN "can_approve_members" BOOLEAN,
  ADD COLUMN "can_manage_zones" BOOLEAN;

-- 5. Joining by code without the owner's approval, when the family says so.
--    Every existing family keeps approval on.
ALTER TABLE "public"."families"
  ADD COLUMN "require_approval" BOOLEAN NOT NULL DEFAULT true;

-- 6. "Làm mới vị trí ngay": ask a member's phone for its position now.
ALTER TABLE "public"."phone_commands"
  DROP CONSTRAINT "phone_commands_type_check",
  ADD CONSTRAINT "phone_commands_type_check"
    CHECK ("command_type" IN (
      'lock', 'unlock', 'ring', 'stop_ring', 'warning', 'locate'
    ));
