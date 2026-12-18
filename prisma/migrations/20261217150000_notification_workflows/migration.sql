-- Additive notification completion. No SOS tables, triggers or policies change.
ALTER TABLE public.family_members
  ADD COLUMN join_invite_code VARCHAR(20),
  ADD COLUMN join_rejection_reason VARCHAR(500);
ALTER TABLE public.profile_change_requests ADD COLUMN rejection_reason VARCHAR(500);

CREATE TABLE public.phone_time_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_request_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  family_id UUID NOT NULL REFERENCES public.families(id) ON DELETE CASCADE,
  member_id UUID NOT NULL REFERENCES public.family_members(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  minutes INTEGER NOT NULL DEFAULT 15 CHECK (minutes = 15),
  status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  reason VARCHAR(500),
  expires_at TIMESTAMPTZ(6) NOT NULL,
  decided_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ(6),
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT phone_time_request_client_key UNIQUE (user_id,client_request_id),
  CONSTRAINT phone_time_decision_consistency CHECK ((status = 'pending' AND decided_at IS NULL) OR (status <> 'pending' AND decided_at IS NOT NULL))
);
CREATE UNIQUE INDEX phone_time_one_pending_day ON public.phone_time_requests(user_id,day) WHERE status = 'pending';
CREATE INDEX idx_phone_time_user_day ON public.phone_time_requests(user_id,day,status);
CREATE INDEX idx_phone_time_member_day ON public.phone_time_requests(member_id,day,status);
CREATE INDEX idx_phone_time_family ON public.phone_time_requests(family_id);
CREATE INDEX idx_phone_time_decider ON public.phone_time_requests(decided_by);
ALTER TABLE public.phone_time_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.phone_time_requests FROM anon,authenticated;
-- Nest's database role performs authorized access; clients use the API only.
