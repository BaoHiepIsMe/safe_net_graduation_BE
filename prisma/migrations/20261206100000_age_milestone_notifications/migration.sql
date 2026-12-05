-- 18th-birthday notices (docs/technical-debt-plan.md, item 16). Each one
-- points at its own source row, so the recipient/source unique key makes it
-- a one-off even with a missed sweep or a second server instance.
ALTER TABLE "public"."notifications"
  ADD CONSTRAINT "notifications_member_turning_18_source_check"
    CHECK ("notification_type" <> 'member_turning_18'
       OR ("related_table" = 'family_member_turning_18' AND "related_id" IS NOT NULL)),
  ADD CONSTRAINT "notifications_member_turned_18_source_check"
    CHECK ("notification_type" <> 'member_turned_18'
       OR ("related_table" = 'profile_turned_18' AND "related_id" IS NOT NULL));
