-- "Mối quan hệ" of an emergency contact (Figma 04.12b): who the person is to
-- the owner. Nullable and additive: existing contacts keep working with no
-- relationship until edited.
ALTER TABLE "public"."sos_contacts"
  ADD COLUMN "relationship" VARCHAR(20);

ALTER TABLE "public"."sos_contacts"
  ADD CONSTRAINT "sos_contacts_relationship_check"
  CHECK (
    "relationship" IS NULL
    OR "relationship" IN ('family', 'doctor', 'neighbor', 'other')
  );
