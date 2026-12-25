-- App ratings, support tickets and the masked accounts behind them.
--
-- The two public tables belong to app users and are written by the app's API.
-- The portal's role sees them only through what is granted at the end: a
-- staff member reads the tickets assigned to them and nobody else's, by row
-- level security, whatever the portal's code asks for.

-- 1. App ratings -----------------------------------------------------------

CREATE TABLE public.app_ratings (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  stars smallint NOT NULL CHECK (stars BETWEEN 1 AND 5),
  highlights varchar(20)[] NOT NULL DEFAULT '{}'
    CHECK (highlights <@ ARRAY['easyToUse', 'accurateMap', 'fastAlerts', 'handyReminders']::varchar[]
           AND cardinality(highlights) <= 4),
  -- The author's own words, encrypted: only the author gets them back.
  sealed_comment text,
  -- New on every write. Random, so that it tells nothing about other ratings.
  revision uuid NOT NULL DEFAULT gen_random_uuid(),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now()
);
CREATE INDEX idx_app_ratings_updated ON public.app_ratings (updated_at);

-- The filtered comment Support works through. An edit replaces the row, so an
-- old text and its code stop existing; a withdrawn rating takes it along.
CREATE TABLE admin.rating_feedback (
  ref varchar(20) PRIMARY KEY DEFAULT admin.random_code('PH'),
  user_id uuid NOT NULL UNIQUE REFERENCES public.app_ratings(user_id) ON DELETE CASCADE,
  comment text NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'reviewing', 'done')),
  assignee_id uuid REFERENCES admin.staff(id),
  updated_at timestamptz(6) NOT NULL DEFAULT now()
);
CREATE INDEX idx_rating_feedback_assignee ON admin.rating_feedback (assignee_id, status);

-- 2. Accounts by random code ------------------------------------------------

-- Made when a case first needs one. Not derived from the account's id.
CREATE TABLE admin.account_refs (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  ref varchar(20) NOT NULL UNIQUE DEFAULT admin.random_code('TK')
);

CREATE FUNCTION admin.account_ref_of(account uuid) RETURNS varchar
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE found varchar;
BEGIN
  INSERT INTO admin.account_refs (user_id) VALUES (account) ON CONFLICT (user_id) DO NOTHING;
  SELECT ref INTO found FROM admin.account_refs WHERE user_id = account;
  RETURN found;
END;
$$;

-- a***@gmail.com. Only well-known providers keep their name, since a private
-- domain can name a person; a local part of one or two characters is hidden.
CREATE FUNCTION admin.mask_email(email text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN email IS NULL OR email = '' THEN NULL
    WHEN position('@' IN email) < 2 THEN '***'
    ELSE
      CASE WHEN char_length(split_part(email, '@', 1)) > 2
           THEN left(email, 1) || '***' ELSE '***' END
      || '@' ||
      CASE WHEN lower(split_part(email, '@', 2)) IN
             ('gmail.com', 'yahoo.com', 'yahoo.com.vn', 'outlook.com', 'hotmail.com', 'icloud.com')
           THEN lower(split_part(email, '@', 2)) ELSE '***' END
  END
$$;

-- *******139, or nothing readable when the number is short.
CREATE FUNCTION admin.mask_phone(phone text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN phone IS NULL OR phone = '' THEN NULL
    WHEN char_length(phone) < 9 THEN '***'
    ELSE repeat('*', 7) || right(phone, 3)
  END
$$;

-- 3. Support tickets ---------------------------------------------------------

CREATE TABLE public.support_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref varchar(20) NOT NULL UNIQUE DEFAULT admin.random_code('HT'),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  account_ref varchar(20) NOT NULL REFERENCES admin.account_refs(ref) ON DELETE CASCADE,
  category varchar(20) NOT NULL CHECK (category IN
    ('access', 'verification', 'app_error', 'notifications', 'privacy', 'feedback', 'complaint', 'abuse')),
  priority varchar(10) NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high')),
  status varchar(20) NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'in_progress', 'waiting_user', 'resolved', 'closed')),
  assignee_id uuid REFERENCES admin.staff(id),
  -- A retried request finds the ticket it already made.
  client_request_id uuid NOT NULL,
  fingerprint varchar(64) NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  resolved_at timestamptz(6),
  closed_at timestamptz(6),
  UNIQUE (user_id, client_request_id)
);
CREATE INDEX idx_support_tickets_user ON public.support_tickets (user_id, updated_at DESC);
CREATE INDEX idx_support_tickets_assignee ON public.support_tickets (assignee_id, updated_at DESC);
CREATE INDEX idx_support_tickets_open ON public.support_tickets (status) WHERE status <> 'closed';

CREATE TABLE public.support_ticket_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES public.support_tickets(id) ON DELETE CASCADE,
  author varchar(10) NOT NULL CHECK (author IN ('user', 'staff')),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  client_request_id uuid NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  -- When the user was told about a staff reply; the worker retries until then.
  notified_at timestamptz(6),
  UNIQUE (ticket_id, author, client_request_id)
);
CREATE INDEX idx_support_messages_unnotified ON public.support_ticket_messages (created_at)
  WHERE author = 'staff' AND notified_at IS NULL;
CREATE INDEX idx_support_messages_ticket ON public.support_ticket_messages (ticket_id, created_at);

-- Between staff only: no app route reads these two tables.
CREATE TABLE admin.ticket_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES public.support_tickets(id) ON DELETE CASCADE,
  staff_code varchar(20) NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at timestamptz(6) NOT NULL DEFAULT now()
);
CREATE INDEX idx_ticket_notes_ticket ON admin.ticket_notes (ticket_id, created_at);

CREATE TABLE admin.ticket_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ticket_id uuid NOT NULL REFERENCES public.support_tickets(id) ON DELETE CASCADE,
  -- status | assigned | priority | escalated
  kind varchar(20) NOT NULL,
  detail varchar(40) NOT NULL,
  -- Null when the user or a timer did it.
  staff_code varchar(20),
  at timestamptz(6) NOT NULL DEFAULT now()
);
CREATE INDEX idx_ticket_events_ticket ON admin.ticket_events (ticket_id, id);

-- 4. Who works on what -------------------------------------------------------

-- The caller of a portal transaction, set by the API in the same transaction.
CREATE FUNCTION admin.current_staff() RETURNS uuid
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT nullif(current_setting('admin.staff_id', true), '')::uuid
$$;
CREATE FUNCTION admin.current_staff_role() RETURNS text
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT nullif(current_setting('admin.staff_role', true), '')
$$;

-- The active Support member with the least open work; null when there is none.
CREATE FUNCTION admin.next_support() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.id FROM admin.staff s
  WHERE s.role = 'support' AND s.status = 'active'
  ORDER BY
    (SELECT count(*) FROM public.support_tickets t
     WHERE t.assignee_id = s.id AND t.status <> 'closed')
    + (SELECT count(*) FROM admin.rating_feedback f
       WHERE f.assignee_id = s.id AND f.status <> 'done'),
    s.id
  LIMIT 1
$$;

-- Hands out work that nobody has, or that belonged to someone who left.
CREATE FUNCTION admin.assign_waiting_support_work() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item record; receiver uuid; receiver_code text; moved integer := 0;
BEGIN
  FOR item IN
    SELECT t.id FROM public.support_tickets t
    LEFT JOIN admin.staff s ON s.id = t.assignee_id AND s.role = 'support' AND s.status = 'active'
    WHERE t.status <> 'closed' AND s.id IS NULL
    ORDER BY t.created_at LIMIT 200 FOR UPDATE OF t SKIP LOCKED
  LOOP
    receiver := admin.next_support();
    EXIT WHEN receiver IS NULL;
    SELECT code INTO receiver_code FROM admin.staff WHERE id = receiver;
    UPDATE public.support_tickets SET assignee_id = receiver WHERE id = item.id;
    INSERT INTO admin.ticket_events (ticket_id, kind, detail) VALUES (item.id, 'assigned', receiver_code);
    moved := moved + 1;
  END LOOP;
  FOR item IN
    SELECT f.ref FROM admin.rating_feedback f
    LEFT JOIN admin.staff s ON s.id = f.assignee_id AND s.role = 'support' AND s.status = 'active'
    WHERE f.status <> 'done' AND s.id IS NULL
    LIMIT 200 FOR UPDATE OF f SKIP LOCKED
  LOOP
    receiver := admin.next_support();
    EXIT WHEN receiver IS NULL;
    UPDATE admin.rating_feedback SET assignee_id = receiver WHERE ref = item.ref;
    moved := moved + 1;
  END LOOP;
  RETURN moved;
END;
$$;

-- Dispatching by code, kind and workload: a Super Admin sees no text and no
-- account here.
CREATE VIEW admin.ticket_queue AS
  SELECT t.ref, t.category, t.priority, t.status, s.code AS assignee_code,
         t.created_at, t.updated_at
  FROM public.support_tickets t LEFT JOIN admin.staff s ON s.id = t.assignee_id
  WHERE admin.current_staff_role() = 'super_admin';

CREATE VIEW admin.support_workload AS
  SELECT s.code, s.display_name,
         (SELECT count(*) FROM public.support_tickets t
          WHERE t.assignee_id = s.id AND t.status <> 'closed')::int AS open_tickets
  FROM admin.staff s
  WHERE s.role = 'support' AND s.status = 'active'
    AND admin.current_staff_role() = 'super_admin';

CREATE FUNCTION admin.assign_ticket(ticket_ref text, receiver_code text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE receiver uuid; ticket uuid;
BEGIN
  IF admin.current_staff_role() IS DISTINCT FROM 'super_admin' THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT id INTO receiver FROM admin.staff
  WHERE code = receiver_code AND role = 'support' AND status = 'active';
  IF receiver IS NULL THEN RETURN false; END IF;
  UPDATE public.support_tickets SET assignee_id = receiver, updated_at = now()
  WHERE ref = ticket_ref AND status <> 'closed' AND assignee_id IS DISTINCT FROM receiver
  RETURNING id INTO ticket;
  IF ticket IS NULL THEN RETURN false; END IF;
  INSERT INTO admin.ticket_events (ticket_id, kind, detail, staff_code)
  SELECT ticket, 'assigned', receiver_code, code FROM admin.staff WHERE id = admin.current_staff();
  RETURN true;
END;
$$;

-- 5. Masked accounts, only those a staff member has a case for ----------------

CREATE FUNCTION admin.accounts_in_scope() RETURNS TABLE (user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT t.user_id FROM public.support_tickets t
  WHERE admin.current_staff_role() = 'support'
    AND t.assignee_id = admin.current_staff() AND t.status <> 'closed'
$$;

-- A function, so that the caller needs no right on what is behind it.
CREATE FUNCTION admin.masked_accounts() RETURNS TABLE (
  ref varchar, email text, email_verified boolean, phone text, phone_verified boolean,
  status varchar, created_on date, deletion_requested_on date, deletion_due_on date,
  deletion_overdue boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.ref,
         admin.mask_email(p.email), p.email_verified_at IS NOT NULL,
         admin.mask_phone(p.phone), p.phone_verified_at IS NOT NULL,
         p.account_status,
         (p.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date,
         CASE WHEN p.account_status = 'pending_deletion'
              THEN (p.deletion_requested_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date END,
         CASE WHEN p.account_status = 'pending_deletion'
              THEN (p.deletion_due_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date END,
         -- The hourly job has tried and failed at least twice.
         p.account_status = 'pending_deletion' AND p.deletion_due_at < now() - interval '3 hours'
  FROM public.profiles p
  JOIN admin.account_refs r ON r.user_id = p.id
  WHERE p.account_status <> 'staff'
    AND p.id IN (SELECT user_id FROM admin.accounts_in_scope())
$$;
CREATE VIEW admin.visible_accounts AS SELECT * FROM admin.masked_accounts();

-- The code of the account behind an assigned ticket, if the caller already
-- knows its exact address or number. One answer for "no" and "not yours".
CREATE FUNCTION admin.match_account(case_ref text, contact_kind text, contact text) RETURNS varchar
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.ref FROM public.support_tickets t
  JOIN public.profiles p ON p.id = t.user_id
  JOIN admin.account_refs r ON r.user_id = p.id
  WHERE admin.current_staff_role() = 'support'
    AND t.ref = case_ref AND t.assignee_id = admin.current_staff() AND t.status <> 'closed'
    AND ((contact_kind = 'email' AND lower(p.email) = lower(contact))
      OR (contact_kind = 'phone' AND p.phone = contact))
$$;

-- 6. Mail the portal causes --------------------------------------------------

-- What to send, never the text: it is composed from current data when it goes
-- out, so a withdrawn rating is not mailed late.
CREATE TABLE admin.mail_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind varchar(20) NOT NULL CHECK (kind IN ('rating', 'verify_email', 'recovery_guide')),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  -- The rating revision, or null.
  revision uuid UNIQUE,
  status varchar(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'dropped')),
  attempts smallint NOT NULL DEFAULT 0,
  next_attempt_at timestamptz(6) NOT NULL DEFAULT now(),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  sent_at timestamptz(6)
);
CREATE INDEX idx_admin_mail_due ON admin.mail_outbox (next_attempt_at) WHERE status = 'pending';
CREATE INDEX idx_admin_mail_user ON admin.mail_outbox (user_id, kind, created_at DESC);

-- Queues a guide to the account's own saved address. The caller gets the same
-- answer whether it was queued, was sent recently or does not apply.
CREATE FUNCTION admin.queue_guidance(case_ref text, guidance text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE account uuid; address text; verified boolean;
BEGIN
  SELECT p.id, p.email, p.email_verified_at IS NOT NULL INTO account, address, verified
  FROM public.support_tickets t JOIN public.profiles p ON p.id = t.user_id
  WHERE admin.current_staff_role() = 'support' AND t.ref = case_ref
    AND t.assignee_id = admin.current_staff() AND t.status <> 'closed'
    AND p.account_status = 'active'
  FOR UPDATE OF p;
  IF account IS NULL THEN RETURN false; END IF;
  -- An unverified address may belong to a stranger: only the request to
  -- verify it goes there.
  IF address IS NOT NULL AND verified = (guidance = 'recovery_guide')
     AND NOT EXISTS (SELECT 1 FROM admin.mail_outbox m
                     WHERE m.user_id = account AND m.kind = guidance
                       AND m.created_at > now() - interval '24 hours') THEN
    INSERT INTO admin.mail_outbox (kind, user_id) VALUES (guidance, account);
  END IF;
  RETURN true;
END;
$$;

-- 7. Totals ------------------------------------------------------------------

-- Current ratings last changed at or after [since], one per account. The API
-- decides which of these figures are large enough to leave the server.
CREATE FUNCTION admin.rating_totals(since timestamptz, bucket text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH rated AS (
    SELECT stars, highlights, updated_at FROM public.app_ratings
    WHERE since IS NULL OR updated_at >= since
  )
  SELECT jsonb_build_object(
    'stars', (SELECT coalesce(jsonb_object_agg(stars, n), '{}') FROM
               (SELECT stars, count(*) n FROM rated GROUP BY stars) s),
    'highlights', (SELECT coalesce(jsonb_object_agg(tag, n), '{}') FROM
               (SELECT tag, count(*) n FROM rated, unnest(highlights) tag GROUP BY tag) h),
    'trend', (SELECT coalesce(jsonb_agg(jsonb_build_object('start', start, 'count', n, 'sum', total) ORDER BY start), '[]') FROM
               (SELECT date_trunc(bucket, updated_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS start,
                       count(*) n, sum(stars) total FROM rated GROUP BY 1) t)
  )
$$;

-- The figures of the dashboard: counts only. Staff identities are not users.
-- "Active" means the app renewed its sign-in session in the period, which a
-- phone does about hourly while in use; a session signed out since is gone.
CREATE FUNCTION admin.dashboard_totals(bucket text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH people AS (
    SELECT id, account_status, created_at FROM public.profiles
    WHERE account_status IN ('active', 'pending_deletion')
  ), renewed AS (
    SELECT s.user_id, max(greatest(s.created_at, s.updated_at)) AS at
    FROM auth.sessions s JOIN people p ON p.id = s.user_id GROUP BY s.user_id
  )
  SELECT jsonb_build_object(
    'accounts', (SELECT count(*) FROM people),
    'newAccounts7d', (SELECT count(*) FROM people WHERE created_at > now() - interval '7 days'),
    'newAccounts30d', (SELECT count(*) FROM people WHERE created_at > now() - interval '30 days'),
    'activeAccounts7d', (SELECT count(*) FROM renewed WHERE at > now() - interval '7 days'),
    'activeAccounts30d', (SELECT count(*) FROM renewed WHERE at > now() - interval '30 days'),
    'pendingDeletions', (SELECT count(*) FROM people WHERE account_status = 'pending_deletion'),
    'families', (SELECT count(*) FROM public.families WHERE status = 'active'),
    'registrations', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('start', start::date, 'count', n) ORDER BY start), '[]')
      FROM (
        SELECT slot AS start, count(p.id) AS n
        FROM generate_series(
          date_trunc(bucket, now() AT TIME ZONE 'Asia/Ho_Chi_Minh')
            - CASE bucket WHEN 'day' THEN interval '29 days' WHEN 'week' THEN interval '11 weeks'
                          ELSE interval '11 months' END,
          date_trunc(bucket, now() AT TIME ZONE 'Asia/Ho_Chi_Minh'),
          ('1 ' || bucket)::interval) slot
        LEFT JOIN people p
          ON date_trunc(bucket, p.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh') = slot
        GROUP BY slot
      ) slots),
    'tickets', (SELECT coalesce(jsonb_object_agg(status, n), '{}') FROM
      (SELECT status, count(*) n FROM public.support_tickets WHERE status <> 'closed' GROUP BY status) t),
    'pushes24h', (SELECT jsonb_build_object(
        'accepted', count(*) FILTER (WHERE status = 'accepted'),
        'failed', count(*) FILTER (WHERE status = 'failed'))
      FROM public.notification_deliveries WHERE created_at > now() - interval '24 hours')
  )
$$;

-- 8. Rights ------------------------------------------------------------------

ALTER TABLE public.app_ratings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_ticket_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin.rating_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin.account_refs ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin.ticket_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin.ticket_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin.mail_outbox ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.app_ratings, public.support_tickets, public.support_ticket_messages
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL TABLES IN SCHEMA admin FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA admin FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA admin FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  admin.current_staff(), admin.current_staff_role(),
  admin.masked_accounts(), admin.assign_ticket(text, text), admin.match_account(text, text, text),
  admin.queue_guidance(text, text), admin.rating_totals(timestamptz, text),
  admin.dashboard_totals(text)
  TO safenet_admin;
GRANT SELECT ON admin.ticket_queue, admin.support_workload, admin.visible_accounts TO safenet_admin;

GRANT SELECT (ref, comment, status, assignee_id), UPDATE (status, updated_at)
  ON admin.rating_feedback TO safenet_admin;
CREATE POLICY rating_feedback_assigned ON admin.rating_feedback TO safenet_admin
  USING (admin.current_staff_role() = 'support' AND assignee_id = admin.current_staff());

-- No user_id: staff get the account's code.
GRANT USAGE ON SCHEMA public TO safenet_admin;
GRANT SELECT (id, ref, account_ref, category, priority, status, assignee_id, created_at, updated_at, resolved_at, closed_at),
      UPDATE (priority, status, updated_at, resolved_at, closed_at)
  ON public.support_tickets TO safenet_admin;
CREATE POLICY support_tickets_assigned ON public.support_tickets TO safenet_admin
  USING (admin.current_staff_role() = 'support' AND assignee_id = admin.current_staff());

GRANT SELECT (id, ticket_id, author, body, created_at, client_request_id),
      INSERT (id, ticket_id, author, body, client_request_id, created_at)
  ON public.support_ticket_messages TO safenet_admin;
CREATE POLICY support_messages_read ON public.support_ticket_messages FOR SELECT TO safenet_admin
  USING (ticket_id IN (SELECT id FROM public.support_tickets));
CREATE POLICY support_messages_reply ON public.support_ticket_messages FOR INSERT TO safenet_admin
  WITH CHECK (author = 'staff' AND ticket_id IN (SELECT id FROM public.support_tickets));

GRANT SELECT, INSERT ON admin.ticket_notes TO safenet_admin;
CREATE POLICY ticket_notes_assigned ON admin.ticket_notes TO safenet_admin
  USING (ticket_id IN (SELECT id FROM public.support_tickets))
  WITH CHECK (ticket_id IN (SELECT id FROM public.support_tickets));
GRANT SELECT, INSERT ON admin.ticket_events TO safenet_admin;
CREATE POLICY ticket_events_assigned ON admin.ticket_events TO safenet_admin
  USING (ticket_id IN (SELECT id FROM public.support_tickets))
  WITH CHECK (ticket_id IN (SELECT id FROM public.support_tickets));
