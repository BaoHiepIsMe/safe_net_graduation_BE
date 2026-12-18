-- Camera fall snapshots: one JPEG per camera fall, in a private bucket.
-- Only the backend (service role) writes and signs; there is no public read
-- and no storage policy for app users. `fall_events.image_url` keeps the
-- object path, never a public URL.

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'fall-snapshots',
  'fall-snapshots',
  false,
  524288,
  ARRAY['image/jpeg']
)
ON CONFLICT (id) DO NOTHING;
