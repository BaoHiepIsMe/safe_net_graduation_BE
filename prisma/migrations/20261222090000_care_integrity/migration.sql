BEGIN;

-- Shared trigger also guards phone rules, app limits and usage logs.
CREATE OR REPLACE FUNCTION "public"."enforce_phone_target_binding"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  target_user UUID;
  target_family UUID;
  target_dob DATE;
  target_status TEXT;
  family_status TEXT;
  device_user UUID;
  device_active BOOLEAN;
  expected_family UUID;
  expected_device UUID;
BEGIN
  SELECT fm."user_id", fm."family_id", p."date_of_birth", fm."status", f."status"
  INTO target_user, target_family, target_dob, target_status, family_status
  FROM "public"."family_members" fm
  JOIN "public"."families" f ON f."id" = fm."family_id"
  JOIN "public"."profiles" p ON p."id" = fm."user_id"
  WHERE fm."id" = NEW."member_id";

  expected_family := COALESCE(
    (to_jsonb(NEW) ->> 'family_id')::UUID,
    target_family
  );

  IF target_user IS NULL OR target_family <> expected_family
     OR (
       NOT (TG_TABLE_NAME = 'phone_commands' AND
            (to_jsonb(NEW) ->> 'command_type') IS NOT DISTINCT FROM 'locate')
       AND (target_dob IS NULL OR
            EXTRACT(YEAR FROM age((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, target_dob)) >= 18)
     )
     OR target_status <> 'accepted'
     OR family_status <> 'active' THEN
    RAISE EXCEPTION 'Phone target must be an eligible member in the active family';
  END IF;

  IF TG_TABLE_NAME IN ('phone_usage_logs', 'phone_commands') THEN
    expected_device := COALESCE(
      (to_jsonb(NEW) ->> 'device_id')::UUID,
      (to_jsonb(NEW) ->> 'target_device_id')::UUID
    );
    SELECT "user_id", "is_active" INTO device_user, device_active
    FROM "public"."devices"
    WHERE "id" = expected_device;
    IF device_user IS NULL OR device_user <> target_user OR NOT device_active THEN
      RAISE EXCEPTION 'Phone target device must be active and owned by the target member';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION "public"."enforce_phone_target_binding"() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION "public"."enforce_daily_status_context"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM "public"."family_members" fm
    JOIN "public"."families" f ON f."id" = fm."family_id"
    JOIN "public"."profiles" p ON p."id" = fm."user_id"
    WHERE fm."id" = NEW."member_id"
      AND fm."family_id" = NEW."family_id"
      AND fm."user_id" = NEW."subject_user_id"
      AND fm."status" = 'accepted'
      AND (
        fm."is_care_recipient" = true
        OR (fm."can_manage_care" AND NOT fm."is_hired")
        OR (
          p."date_of_birth" IS NOT NULL
          AND EXTRACT(YEAR FROM age((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, p."date_of_birth")) < 18
        )
      )
      AND f."status" = 'active'
  ) THEN
    RAISE EXCEPTION 'Daily Status subject must be an eligible current family member';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION "public"."enforce_daily_status_context"() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.enforce_daily_status_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT (OLD.summary ? 'analysis')
     AND NEW.summary ? 'analysis'
     AND NEW.summary -> 'analysis' <> 'null'::jsonb
     AND (NEW.summary - 'analysis') = OLD.summary
     AND (to_jsonb(NEW) - 'summary') = (to_jsonb(OLD) - 'summary') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Finalized Daily Status reports are immutable';
END;
$$;

-- PostgreSQL also removes column UPDATE grants. Keep read grants intact.
REVOKE UPDATE ON public.profiles, public.user_settings, public.biometric_settings FROM authenticated, anon, PUBLIC;
DROP POLICY IF EXISTS profiles_update_own ON public.profiles;
DROP POLICY IF EXISTS user_settings_update_own ON public.user_settings;
DROP POLICY IF EXISTS biometric_settings_update_own ON public.biometric_settings;

CREATE FUNCTION public.check_profile_birth_date() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  today date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
BEGIN
  IF NEW.date_of_birth > today THEN
    RAISE EXCEPTION 'Future birth date' USING ERRCODE = '23514';
  END IF;
  IF NEW.date_of_birth > (today - interval '18 years')::date AND EXISTS (
    SELECT 1 FROM public.family_members m JOIN public.families f ON f.id = m.family_id
    WHERE m.user_id = NEW.id AND m.status = 'accepted' AND f.status = 'active'
      AND (m.can_manage_care OR f.owner_user_id = NEW.id)
  ) THEN
    RAISE EXCEPTION 'An active family manager must be an adult' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.check_profile_birth_date() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER trg_profile_birth_date BEFORE INSERT OR UPDATE OF date_of_birth
ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.check_profile_birth_date();

COMMIT;
