-- Additive migration: historical events are not sent again.
ALTER TABLE public.geofence_events ADD COLUMN notification_due_at timestamptz(6);
CREATE INDEX geofence_events_notification_due_idx ON public.geofence_events(notification_due_at, id);
ALTER TABLE public.notification_deliveries ADD COLUMN lease_token uuid, ADD COLUMN lease_until timestamptz(6);
ALTER TABLE public.cameras ADD COLUMN client_request_id uuid, ADD COLUMN request_fingerprint varchar(64);
CREATE UNIQUE INDEX cameras_client_request_key ON public.cameras(created_by, client_request_id);
ALTER TABLE public.conversations ADD COLUMN client_request_id uuid, ADD COLUMN request_fingerprint varchar(64);
CREATE UNIQUE INDEX conversations_client_request_key ON public.conversations(creator_user_id, client_request_id);
ALTER TABLE public.geofences ADD COLUMN client_request_id uuid, ADD COLUMN request_fingerprint varchar(64);
CREATE UNIQUE INDEX geofences_client_request_key ON public.geofences(created_by, client_request_id);
