-- One signed-in device per account: who holds the account now, the e-mailed
-- codes that let another device take over, the e-mails, and who ended an SOS.
CREATE TABLE public.account_sessions (
  -- Supabase owns auth.sessions and deletes its rows, so no foreign key.
  session_id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  installation_id uuid,
  device_name varchar(100),
  platform varchar(30),
  started_at timestamptz(6) NOT NULL DEFAULT now(),
  ended_at timestamptz(6),
  end_reason varchar(20),
  replaced_by uuid,
  CONSTRAINT account_sessions_end_check CHECK (
    (ended_at IS NULL) = (end_reason IS NULL)
    AND (end_reason IS NULL OR end_reason IN ('signed_out', 'replaced', 'not_enforced'))
  )
);
CREATE UNIQUE INDEX account_sessions_one_active ON public.account_sessions (user_id)
  WHERE ended_at IS NULL;
CREATE INDEX idx_account_sessions_user_time ON public.account_sessions (user_id, started_at DESC);

CREATE TABLE public.login_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  installation_id uuid NOT NULL,
  -- HMAC of the code; the code itself is only ever in the e-mail.
  code_hash varchar(64) NOT NULL,
  failed_attempts smallint NOT NULL DEFAULT 0 CHECK (failed_attempts BETWEEN 0 AND 5),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  expires_at timestamptz(6) NOT NULL,
  closed_at timestamptz(6)
);
CREATE INDEX idx_login_challenges_user_time ON public.login_challenges (user_id, created_at DESC);

-- Every e-mail sent or waiting, without its address or any code.
CREATE TABLE public.login_emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind varchar(20) NOT NULL CHECK (kind IN ('code', 'device_changed')),
  payload jsonb NOT NULL DEFAULT '{}',
  status varchar(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts smallint NOT NULL DEFAULT 0,
  next_attempt_at timestamptz(6) NOT NULL DEFAULT now(),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  sent_at timestamptz(6)
);
CREATE INDEX idx_login_emails_user ON public.login_emails (user_id);
CREATE INDEX idx_login_emails_due ON public.login_emails (next_attempt_at) WHERE status = 'pending';
CREATE INDEX idx_login_emails_sent ON public.login_emails (sent_at) WHERE sent_at IS NOT NULL;

ALTER TABLE public.account_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.login_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.login_emails ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_sessions, public.login_challenges, public.login_emails
  FROM anon, authenticated;

-- Null while the person who sent the SOS ended it themself.
ALTER TABLE public.sos_events
  ADD COLUMN resolved_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL;
CREATE INDEX idx_sos_events_resolved_by ON public.sos_events (resolved_by)
  WHERE resolved_by IS NOT NULL;
