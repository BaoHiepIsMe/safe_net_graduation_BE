BEGIN;
ALTER TABLE public.reminders ADD COLUMN cancelled_through timestamptz;
-- Pre-existing inactive schedules do not record why they stopped.
-- Do not reactivate or resend them during the upgrade.
UPDATE public.reminders SET cancelled_through = now() WHERE NOT is_active;
ALTER TABLE public.messages ADD COLUMN notification_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE public.geofence_events ADD COLUMN notification_attempts integer NOT NULL DEFAULT 0;
DROP INDEX IF EXISTS public.geofence_events_notification_due_idx;
CREATE INDEX geofence_events_notification_due_idx ON public.geofence_events(notification_due_at, id)
  WHERE notification_due_at IS NOT NULL AND notification_attempts < 8;
CREATE INDEX idx_phone_usage_member_end ON public.phone_usage_logs(member_id, end_time);
COMMIT;
