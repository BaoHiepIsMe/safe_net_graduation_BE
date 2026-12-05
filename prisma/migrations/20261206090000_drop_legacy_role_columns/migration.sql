-- Drop the legacy role columns (docs/technical-debt.md). Access now comes from
-- profiles.ui_mode and the family_members care flags; no code, trigger,
-- function, policy or index reads these columns any more.
ALTER TABLE "public"."profiles"
  DROP CONSTRAINT IF EXISTS "profiles_role_supported",
  DROP COLUMN IF EXISTS "role";

ALTER TABLE "public"."family_members"
  DROP CONSTRAINT IF EXISTS "family_members_role_supported",
  DROP COLUMN IF EXISTS "role";
