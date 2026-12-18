-- Muting delivery must not stop camera detection or remove historical events.
BEGIN;
ALTER TABLE public.cameras ADD COLUMN family_alerts_enabled boolean NOT NULL DEFAULT true;
-- Keep muted events silent during later repair scans, even after unmuting.
ALTER TABLE public.fall_events ADD COLUMN camera_alerts_muted boolean NOT NULL DEFAULT false;
COMMIT;
