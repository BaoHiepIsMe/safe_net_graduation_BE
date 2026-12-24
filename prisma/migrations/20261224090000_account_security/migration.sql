-- Account security: verified contacts, password age, the 30-day deletion wait,
-- and which Supabase Auth session each device is signed in with.
ALTER TABLE public.profiles
  ADD COLUMN email_verified_at timestamptz(6),
  ADD COLUMN phone_verified_at timestamptz(6),
  ADD COLUMN password_changed_at timestamptz(6),
  ADD COLUMN deletion_requested_at timestamptz(6),
  ADD COLUMN deletion_due_at timestamptz(6),
  ADD COLUMN deletion_reason varchar(30);

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_pending_deletion_due_check
  CHECK (account_status IS DISTINCT FROM 'pending_deletion' OR deletion_due_at IS NOT NULL);

CREATE INDEX idx_profiles_deletion_due ON public.profiles (deletion_due_at)
  WHERE account_status = 'pending_deletion';

-- No foreign key: Supabase owns auth.sessions and deletes its rows on logout.
ALTER TABLE public.devices ADD COLUMN auth_session_id uuid;
