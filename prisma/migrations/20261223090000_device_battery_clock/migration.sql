ALTER TABLE public.devices ADD COLUMN battery_recorded_at timestamptz(6);
UPDATE public.devices SET battery_recorded_at = last_seen_at WHERE battery_level IS NOT NULL;
