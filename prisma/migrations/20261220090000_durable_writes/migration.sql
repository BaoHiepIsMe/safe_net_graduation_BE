ALTER TABLE public.locations ADD COLUMN client_location_id uuid, ADD COLUMN request_fingerprint varchar(64);
CREATE UNIQUE INDEX locations_client_request_key ON public.locations (device_id, client_location_id);

ALTER TABLE public.families ADD COLUMN request_actor_id uuid;
ALTER TABLE public.families ADD COLUMN client_request_id uuid, ADD COLUMN request_fingerprint varchar(64);
CREATE UNIQUE INDEX families_client_request_key ON public.families (request_actor_id, client_request_id);

ALTER TABLE public.reminders ADD COLUMN client_request_id uuid, ADD COLUMN request_fingerprint varchar(64);
CREATE UNIQUE INDEX reminders_client_request_key ON public.reminders (created_by, client_request_id);

ALTER TABLE public.fall_events ADD COLUMN request_fingerprint varchar(64);
-- NULL means no notification work. Historical messages must not be pushed again.
ALTER TABLE public.messages ADD COLUMN notification_due_at timestamptz(6);
CREATE INDEX messages_notification_due_idx ON public.messages (notification_due_at, id)
  WHERE notification_due_at IS NOT NULL;
