-- "Nhắc 10p": the recipient snoozes a due reminder. A snooze is a resend
-- request that is held until send_at; a care manager's resend keeps
-- send_at = created_at and goes out at once as before.
ALTER TABLE public.reminder_resends
  ADD COLUMN send_at timestamptz(6) NOT NULL DEFAULT now();

UPDATE public.reminder_resends SET send_at = created_at;

DROP INDEX IF EXISTS public.idx_reminder_resends_pending;
CREATE INDEX idx_reminder_resends_pending
  ON public.reminder_resends(notification_processed_at, send_at);
