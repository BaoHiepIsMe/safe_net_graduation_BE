-- Existing zones remain available at all hours. Member preferences are untouched.
ALTER TABLE public.geofences
  ADD COLUMN alerts_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN alert_schedule_type varchar(16) NOT NULL DEFAULT 'always',
  ADD COLUMN alert_days integer[] NOT NULL DEFAULT ARRAY[1,2,3,4,5,6,7],
  ADD COLUMN alert_start_time time(0) NOT NULL DEFAULT '00:00',
  ADD COLUMN alert_end_time time(0) NOT NULL DEFAULT '23:59',
  ADD COLUMN alert_timezone varchar(100) NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  ADD CONSTRAINT geofence_alert_schedule_valid CHECK (
    alert_schedule_type IN ('always','daily','weekdays','weekend','custom')
    AND cardinality(alert_days) BETWEEN 1 AND 7
    AND alert_days <@ ARRAY[1,2,3,4,5,6,7]
    AND alert_start_time <> alert_end_time
    AND alert_start_time < '24:00' AND alert_end_time < '24:00'
  );
