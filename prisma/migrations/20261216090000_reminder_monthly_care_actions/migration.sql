ALTER TABLE public.reminders DROP CONSTRAINT reminders_schedule_type_check;
ALTER TABLE public.reminders ADD CONSTRAINT reminders_schedule_type_check CHECK (repeat_type IN ('once','daily','weekly','monthly'));
ALTER TABLE public.reminder_logs ADD COLUMN completed_by_user_id uuid, ADD COLUMN completed_by_name varchar(200);
CREATE TABLE public.reminder_resends (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 log_id uuid NOT NULL REFERENCES public.reminder_logs(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 requested_by_user_id uuid NOT NULL,
 created_at timestamptz(6) NOT NULL DEFAULT now(),
 notification_processed_at timestamptz(6)
);
CREATE INDEX idx_reminder_resends_log_time ON public.reminder_resends(log_id,created_at DESC);
CREATE INDEX idx_reminder_resends_pending ON public.reminder_resends(notification_processed_at);
ALTER TABLE public.reminder_resends ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reminder_resends FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.reminder_resends FROM anon, authenticated;
ALTER TABLE public.notifications DROP CONSTRAINT notifications_reminder_source_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_reminder_source_check CHECK (
 notification_type <> 'reminder' OR (related_table IN ('reminder_log','reminder_resend') AND related_id IS NOT NULL)
);
