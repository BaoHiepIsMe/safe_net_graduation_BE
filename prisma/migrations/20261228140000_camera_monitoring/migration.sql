CREATE TABLE public.camera_service_pulses (
  service varchar(12) PRIMARY KEY CHECK (service IN ('gateway', 'ai')),
  heard_at timestamptz NOT NULL,
  active_camera_ids uuid[] NOT NULL
);
ALTER TABLE public.camera_service_pulses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.camera_service_pulses FROM PUBLIC, anon, authenticated;

ALTER TABLE public.cameras
  ADD COLUMN monitoring_status varchar(24)
    CHECK (monitoring_status IN ('protecting', 'disabled', 'camera_offline', 'gateway_down', 'ai_down', 'checking')),
  ADD COLUMN monitoring_since timestamptz,
  ADD COLUMN monitoring_event_id uuid;
