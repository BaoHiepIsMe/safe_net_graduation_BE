-- Security incidents, two-person approvals and restrictions with an end.
--
-- A restriction touches only the features named in it: today sending chat
-- messages and inviting people into a family. Signing in, SOS, fall and other
-- alerts, calls, location, recovery and support never look at these tables.

-- 1. Technical signals -------------------------------------------------------

-- How often something happened in five minutes. Never who or from where.
CREATE TABLE admin.service_counters (
  metric varchar(40) NOT NULL,
  slot timestamptz(6) NOT NULL,
  requests integer NOT NULL DEFAULT 0,
  failures integer NOT NULL DEFAULT 0,
  duration_ms bigint NOT NULL DEFAULT 0,
  slowest_ms integer NOT NULL DEFAULT 0,
  PRIMARY KEY (metric, slot)
);
CREATE INDEX idx_service_counters_slot ON admin.service_counters (slot);

-- 2. Incidents ---------------------------------------------------------------

CREATE TABLE admin.security_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref varchar(20) NOT NULL UNIQUE DEFAULT admin.random_code('SC'),
  kind varchar(20) NOT NULL
    CHECK (kind IN ('takeover', 'code_abuse', 'spam', 'harassment', 'impersonation', 'appeal', 'other')),
  source varchar(10) NOT NULL CHECK (source IN ('ticket', 'signal')),
  ticket_ref varchar(20) REFERENCES public.support_tickets(ref) ON DELETE SET NULL,
  -- The account it is about, which may not be the one that wrote in. Null
  -- until it is known.
  user_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  account_ref varchar(20) REFERENCES admin.account_refs(ref) ON DELETE CASCADE,
  summary text NOT NULL CHECK (char_length(summary) BETWEEN 1 AND 2000),
  status varchar(20) NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'investigating', 'confirmed', 'dismissed', 'closed')),
  assignee_id uuid REFERENCES admin.staff(id),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  closed_at timestamptz(6),
  CONSTRAINT incidents_account_check CHECK ((user_id IS NULL) = (account_ref IS NULL))
);
CREATE UNIQUE INDEX security_incidents_open_ticket_key ON admin.security_incidents (ticket_ref)
  WHERE status NOT IN ('dismissed', 'closed');
CREATE INDEX idx_security_incidents_assignee ON admin.security_incidents (assignee_id, updated_at DESC);
CREATE INDEX idx_security_incidents_user ON admin.security_incidents (user_id);

CREATE TABLE admin.incident_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id uuid NOT NULL REFERENCES admin.security_incidents(id) ON DELETE CASCADE,
  staff_code varchar(20) NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at timestamptz(6) NOT NULL DEFAULT now()
);
CREATE INDEX idx_incident_notes_incident ON admin.incident_notes (incident_id, created_at);

CREATE TABLE admin.incident_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  incident_id uuid NOT NULL REFERENCES admin.security_incidents(id) ON DELETE CASCADE,
  -- opened | status | assigned | account | proposal
  kind varchar(20) NOT NULL,
  detail varchar(40) NOT NULL,
  staff_code varchar(20),
  at timestamptz(6) NOT NULL DEFAULT now()
);
CREATE INDEX idx_incident_events_incident ON admin.incident_events (incident_id, id);

-- 3. Approvals ---------------------------------------------------------------

CREATE TABLE admin.approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref varchar(20) NOT NULL UNIQUE DEFAULT admin.random_code('DX'),
  kind varchar(20) NOT NULL
    CHECK (kind IN ('restriction', 'restriction_lift', 'announcement', 'staff_change')),
  -- The code of what it changes: an account, a restriction, a staff member...
  subject_ref varchar(20) NOT NULL,
  -- So that an erased account takes the proposals about it along.
  user_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  case_ref varchar(20),
  -- Exactly what will be applied. Neither it nor its hash ever changes; other
  -- content needs another proposal.
  payload jsonb NOT NULL,
  payload_hash varchar(64) NOT NULL,
  required smallint NOT NULL CHECK (required BETWEEN 1 AND 2),
  status varchar(10) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'applied', 'rejected', 'withdrawn', 'expired')),
  requester_id uuid NOT NULL REFERENCES admin.staff(id),
  client_request_id uuid NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  expires_at timestamptz(6) NOT NULL DEFAULT now() + interval '7 days',
  settled_at timestamptz(6),
  UNIQUE (requester_id, client_request_id),
  CONSTRAINT approvals_settled_check CHECK ((status = 'pending') = (settled_at IS NULL))
);
CREATE UNIQUE INDEX approvals_pending_key ON admin.approvals (kind, subject_ref) WHERE status = 'pending';
CREATE INDEX idx_approvals_created ON admin.approvals (created_at DESC);
CREATE INDEX idx_approvals_user ON admin.approvals (user_id);

CREATE TABLE admin.approval_decisions (
  approval_id uuid NOT NULL REFERENCES admin.approvals(id) ON DELETE CASCADE,
  approver_id uuid NOT NULL REFERENCES admin.staff(id),
  decision varchar(10) NOT NULL CHECK (decision IN ('approve', 'reject')),
  reason_code varchar(40),
  at timestamptz(6) NOT NULL DEFAULT now(),
  PRIMARY KEY (approval_id, approver_id)
);

CREATE FUNCTION admin.keep_approval() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.status <> 'pending'
     OR (NEW.ref, NEW.kind, NEW.subject_ref, NEW.user_id, NEW.case_ref, NEW.payload, NEW.payload_hash,
         NEW.required, NEW.requester_id, NEW.client_request_id, NEW.created_at, NEW.expires_at)
        IS DISTINCT FROM
        (OLD.ref, OLD.kind, OLD.subject_ref, OLD.user_id, OLD.case_ref, OLD.payload, OLD.payload_hash,
         OLD.required, OLD.requester_id, OLD.client_request_id, OLD.created_at, OLD.expires_at) THEN
    RAISE EXCEPTION 'A proposal cannot be changed' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER approvals_keep_content BEFORE UPDATE ON admin.approvals
  FOR EACH ROW EXECUTE FUNCTION admin.keep_approval();

-- 4. Restrictions ------------------------------------------------------------

CREATE TABLE admin.restrictions (
  ref varchar(20) PRIMARY KEY DEFAULT admin.random_code('HC'),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  account_ref varchar(20) NOT NULL REFERENCES admin.account_refs(ref) ON DELETE CASCADE,
  incident_ref varchar(20) REFERENCES admin.security_incidents(ref) ON DELETE SET NULL,
  approval_ref varchar(20) NOT NULL UNIQUE,
  level varchar(20) NOT NULL CHECK (level IN ('warning', 'feature', 'suspension', 'long_suspension')),
  -- Every feature that can be restricted at all. Adding one needs a check that
  -- nobody's safety depends on it.
  features varchar(20)[] NOT NULL CHECK (features <@ ARRAY['chat_send', 'family_invite']::varchar[]),
  reason_code varchar(20) NOT NULL
    CHECK (reason_code IN ('spam', 'harassment', 'impersonation', 'code_abuse')),
  starts_at timestamptz(6) NOT NULL DEFAULT now(),
  ends_at timestamptz(6) NOT NULL,
  lifted_at timestamptz(6),
  lift_reason varchar(20),
  notified_at timestamptz(6),
  lift_notified_at timestamptz(6),
  CONSTRAINT restrictions_finite CHECK (ends_at > starts_at AND ends_at <= starts_at + interval '181 days'),
  CONSTRAINT restrictions_warning_check CHECK ((level = 'warning') = (cardinality(features) = 0))
);
CREATE INDEX idx_restrictions_user ON admin.restrictions (user_id, ends_at DESC);

-- Whether [account] may not use [feature] now, and until when. The end is
-- compared here, so a late background job never prolongs anything. Nobody is
-- kept from writing to their family while someone in it needs help; that is
-- seen by no staff member.
CREATE FUNCTION admin.active_restriction(account uuid, feature text)
RETURNS TABLE (ref varchar, ends_at timestamptz)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.ref, r.ends_at FROM admin.restrictions r
  WHERE r.user_id = account AND feature = ANY (r.features)
    AND r.lifted_at IS NULL AND now() >= r.starts_at AND now() < r.ends_at
    AND NOT EXISTS (
      SELECT 1 FROM public.sos_events s
      WHERE s.status = 'active' AND s.triggered_at > now() - interval '24 hours'
        AND (s.actor_user_id = account OR s.family_id IN
          (SELECT m.family_id FROM public.family_members m WHERE m.user_id = account AND m.status = 'accepted')))
    AND NOT EXISTS (
      SELECT 1 FROM public.fall_events f
      WHERE f.status IN ('detected', 'sos_sent') AND f.detected_at > now() - interval '24 hours'
        AND f.family_id IN
          (SELECT m.family_id FROM public.family_members m WHERE m.user_id = account AND m.status = 'accepted'))
  ORDER BY r.ends_at DESC LIMIT 1
$$;

-- 5. Handling incidents ------------------------------------------------------

CREATE FUNCTION admin.own_code() RETURNS varchar
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT code FROM admin.staff WHERE id = admin.current_staff()
$$;

-- The active Security member with the least open work. For an appeal, first
-- someone who did not propose the restriction it is about.
CREATE FUNCTION admin.next_security(appeal_of uuid DEFAULT NULL) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.id FROM admin.staff s
  WHERE s.role = 'security' AND s.status = 'active'
  ORDER BY
    EXISTS (SELECT 1 FROM admin.restrictions r JOIN admin.approvals a ON a.ref = r.approval_ref
            WHERE r.user_id = appeal_of AND r.lifted_at IS NULL AND r.ends_at > now() AND a.requester_id = s.id),
    (SELECT count(*) FROM admin.security_incidents i
     WHERE i.assignee_id = s.id AND i.status NOT IN ('dismissed', 'closed')),
    s.id
  LIMIT 1
$$;

-- Support hands a case over with a summary: Security never sees the messages.
-- Only for a takeover or an appeal is the author also the account it is about.
CREATE FUNCTION admin.escalate_ticket(ticket text, incident_kind text, incident_summary text) RETURNS varchar
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE source public.support_tickets; incident admin.security_incidents; about_author boolean;
BEGIN
  SELECT * INTO source FROM public.support_tickets t
  WHERE t.ref = ticket AND admin.current_staff_role() = 'support'
    AND t.assignee_id = admin.current_staff() AND t.status <> 'closed'
  FOR UPDATE;
  IF source.id IS NULL OR EXISTS (
    SELECT 1 FROM admin.security_incidents i
    WHERE i.ticket_ref = ticket AND i.status NOT IN ('dismissed', 'closed')) THEN
    RETURN NULL;
  END IF;
  about_author := incident_kind IN ('takeover', 'appeal');
  INSERT INTO admin.security_incidents (kind, source, ticket_ref, user_id, account_ref, summary, assignee_id)
  VALUES (incident_kind, 'ticket', ticket,
          CASE WHEN about_author THEN source.user_id END,
          CASE WHEN about_author THEN source.account_ref END,
          incident_summary,
          admin.next_security(CASE WHEN incident_kind = 'appeal' THEN source.user_id END))
  RETURNING * INTO incident;
  INSERT INTO admin.incident_events (incident_id, kind, detail, staff_code)
  VALUES (incident.id, 'opened', incident_kind, admin.own_code());
  INSERT INTO admin.ticket_events (ticket_id, kind, detail, staff_code)
  VALUES (source.id, 'escalated', incident.ref, admin.own_code());
  RETURN incident.ref;
END;
$$;

-- From the totals of the signals, so about no account.
CREATE FUNCTION admin.open_incident(incident_kind text, incident_summary text) RETURNS varchar
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE incident admin.security_incidents;
BEGIN
  IF admin.current_staff_role() IS DISTINCT FROM 'security' THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  INSERT INTO admin.security_incidents (kind, source, summary, assignee_id)
  VALUES (incident_kind, 'signal', incident_summary, admin.current_staff())
  RETURNING * INTO incident;
  INSERT INTO admin.incident_events (incident_id, kind, detail, staff_code)
  VALUES (incident.id, 'opened', incident_kind, admin.own_code());
  RETURN incident.ref;
END;
$$;

-- Names the account a report is about, from the exact address or number its
-- author gave. Only among people the author has met in the app, so it cannot
-- be used to find out who has an account.
CREATE FUNCTION admin.link_incident_account(incident text, contact_kind text, contact text) RETURNS varchar
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE case_id uuid; author uuid; found uuid; code varchar;
BEGIN
  SELECT i.id, t.user_id INTO case_id, author
  FROM admin.security_incidents i JOIN public.support_tickets t ON t.ref = i.ticket_ref
  WHERE i.ref = incident AND admin.current_staff_role() = 'security'
    AND i.assignee_id = admin.current_staff()
    AND i.user_id IS NULL AND i.status IN ('new', 'investigating')
  FOR UPDATE OF i;
  IF case_id IS NULL THEN RETURN NULL; END IF;
  SELECT p.id INTO found FROM public.profiles p
  WHERE p.id <> author AND p.account_status IN ('active', 'pending_deletion')
    AND ((contact_kind = 'email' AND lower(p.email) = lower(contact))
      OR (contact_kind = 'phone' AND p.phone = contact))
    AND (EXISTS (SELECT 1 FROM public.family_members a JOIN public.family_members b ON b.family_id = a.family_id
                 WHERE a.user_id = author AND b.user_id = p.id)
      OR EXISTS (SELECT 1 FROM public.family_members m WHERE m.user_id = author AND m.invited_by_user_id = p.id)
      OR EXISTS (SELECT 1 FROM public.conversation_members a
                 JOIN public.conversation_members b ON b.conversation_id = a.conversation_id
                 WHERE a.user_id = author AND b.user_id = p.id));
  IF found IS NULL THEN RETURN NULL; END IF;
  code := admin.account_ref_of(found);
  UPDATE admin.security_incidents SET user_id = found, account_ref = code, updated_at = now() WHERE id = case_id;
  INSERT INTO admin.incident_events (incident_id, kind, detail, staff_code)
  VALUES (case_id, 'account', code, admin.own_code());
  RETURN code;
END;
$$;

-- Whether codes were entered or requested unusually often for the account of
-- an assigned incident in the last day: 'none', 'some' or 'many', no figures.
CREATE FUNCTION admin.incident_signals(incident text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'failedCodes', CASE WHEN failed = 0 THEN 'none' WHEN failed < 5 THEN 'some' ELSE 'many' END,
    'requestedCodes', CASE WHEN asked = 0 THEN 'none' WHEN asked < 5 THEN 'some' ELSE 'many' END)
  FROM (
    SELECT coalesce(sum(c.failed_attempts), 0) AS failed, count(c.id) AS asked
    FROM admin.security_incidents i
    LEFT JOIN public.login_challenges c
      ON c.user_id = i.user_id AND c.created_at > now() - interval '24 hours'
    WHERE i.ref = incident AND admin.current_staff_role() = 'security'
      AND i.assignee_id = admin.current_staff() AND i.user_id IS NOT NULL
    GROUP BY i.id
  ) totals
$$;

CREATE VIEW admin.incident_queue AS
  SELECT i.ref, i.kind, i.source, i.status, s.code AS assignee_code, i.created_at, i.updated_at
  FROM admin.security_incidents i LEFT JOIN admin.staff s ON s.id = i.assignee_id
  WHERE admin.current_staff_role() = 'super_admin';

CREATE VIEW admin.security_workload AS
  SELECT s.code, s.display_name,
         (SELECT count(*) FROM admin.security_incidents i
          WHERE i.assignee_id = s.id AND i.status NOT IN ('dismissed', 'closed'))::int AS open_incidents
  FROM admin.staff s
  WHERE s.role = 'security' AND s.status = 'active'
    AND admin.current_staff_role() = 'super_admin';

CREATE FUNCTION admin.assign_incident(incident text, receiver_code text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE receiver uuid; moved uuid;
BEGIN
  IF admin.current_staff_role() IS DISTINCT FROM 'super_admin' THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT id INTO receiver FROM admin.staff
  WHERE code = receiver_code AND role = 'security' AND status = 'active';
  IF receiver IS NULL THEN RETURN false; END IF;
  UPDATE admin.security_incidents SET assignee_id = receiver, updated_at = now()
  WHERE ref = incident AND status NOT IN ('dismissed', 'closed') AND assignee_id IS DISTINCT FROM receiver
  RETURNING id INTO moved;
  IF moved IS NULL THEN RETURN false; END IF;
  INSERT INTO admin.incident_events (incident_id, kind, detail, staff_code)
  VALUES (moved, 'assigned', receiver_code, admin.own_code());
  RETURN true;
END;
$$;

CREATE FUNCTION admin.assign_waiting_incidents() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item record; receiver uuid; moved integer := 0;
BEGIN
  FOR item IN
    SELECT i.id, CASE WHEN i.kind = 'appeal' THEN i.user_id END AS appeal_of
    FROM admin.security_incidents i
    LEFT JOIN admin.staff s ON s.id = i.assignee_id AND s.role = 'security' AND s.status = 'active'
    WHERE i.status NOT IN ('dismissed', 'closed') AND s.id IS NULL
    ORDER BY i.created_at LIMIT 200 FOR UPDATE OF i SKIP LOCKED
  LOOP
    receiver := admin.next_security(item.appeal_of);
    EXIT WHEN receiver IS NULL;
    UPDATE admin.security_incidents SET assignee_id = receiver WHERE id = item.id;
    INSERT INTO admin.incident_events (incident_id, kind, detail)
    SELECT item.id, 'assigned', code FROM admin.staff WHERE id = receiver;
    moved := moved + 1;
  END LOOP;
  RETURN moved;
END;
$$;

-- 6. Proposing and deciding --------------------------------------------------

-- Stores a proposal; a repeated request finds the one it made. For the
-- functions below only.
CREATE FUNCTION admin.add_approval(
  approval_kind text, subject text, account uuid, case_code text, content jsonb, approvers int, request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE digest text := encode(sha256(convert_to(content::text, 'UTF8')), 'hex'); known admin.approvals; made text;
BEGIN
  SELECT * INTO known FROM admin.approvals
  WHERE requester_id = admin.current_staff() AND client_request_id = request_id;
  IF known.id IS NOT NULL THEN
    RETURN CASE WHEN known.kind = approval_kind AND known.subject_ref = subject AND known.payload_hash = digest
                THEN jsonb_build_object('ref', known.ref) ELSE '{"error": "reused"}' END;
  END IF;
  UPDATE admin.approvals SET status = 'expired', settled_at = now()
  WHERE kind = approval_kind AND subject_ref = subject AND status = 'pending' AND expires_at <= now();
  INSERT INTO admin.approvals
    (kind, subject_ref, user_id, case_ref, payload, payload_hash, required, requester_id, client_request_id)
  VALUES (approval_kind, subject, account, case_code, content, digest, approvers, admin.current_staff(), request_id)
  ON CONFLICT DO NOTHING RETURNING ref INTO made;
  RETURN CASE WHEN made IS NULL THEN '{"error": "pending"}' ELSE jsonb_build_object('ref', made) END;
END;
$$;

CREATE FUNCTION admin.propose_restriction(
  incident text, restriction_level text, only_features text[], reason text, days int, rationale text, request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE about admin.security_incidents; made jsonb;
BEGIN
  SELECT i.* INTO about FROM admin.security_incidents i JOIN public.profiles p ON p.id = i.user_id
  WHERE i.ref = incident AND admin.current_staff_role() = 'security'
    AND i.assignee_id = admin.current_staff() AND i.status = 'confirmed' AND i.kind <> 'appeal'
    AND p.account_status = 'active'
  FOR UPDATE OF i;
  IF about.id IS NULL THEN RETURN '{"error": "not_ready"}'; END IF;
  -- The bounds of each level; the API checks them first and says why.
  IF NOT (CASE restriction_level
       WHEN 'warning' THEN days = 90 AND cardinality(only_features) = 0
       WHEN 'feature' THEN days BETWEEN 1 AND 30 AND cardinality(only_features) = 1
       WHEN 'suspension' THEN days BETWEEN 1 AND 14 AND cardinality(only_features) = 2
       WHEN 'long_suspension' THEN days BETWEEN 15 AND 180 AND cardinality(only_features) = 2
       ELSE false END) THEN
    RETURN '{"error": "bounds"}';
  END IF;
  made := admin.add_approval('restriction', about.account_ref, about.user_id, incident,
    jsonb_build_object('version', 1, 'level', restriction_level, 'features', to_jsonb(only_features),
      'reasonCode', reason, 'days', days, 'rationale', rationale),
    CASE restriction_level WHEN 'long_suspension' THEN 2 ELSE 1 END, request_id);
  IF made ? 'ref' THEN
    INSERT INTO admin.incident_events (incident_id, kind, detail, staff_code)
    SELECT about.id, 'proposal', made ->> 'ref', admin.own_code()
    WHERE NOT EXISTS (SELECT 1 FROM admin.incident_events e
                      WHERE e.incident_id = about.id AND e.kind = 'proposal' AND e.detail = made ->> 'ref');
  END IF;
  RETURN made;
END;
$$;

-- By whoever proposed the restriction or has a case about the account.
CREATE FUNCTION admin.propose_lift(restriction text, reason text, rationale text, request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE target admin.restrictions;
BEGIN
  SELECT r.* INTO target FROM admin.restrictions r
  WHERE r.ref = restriction AND admin.current_staff_role() = 'security'
    AND r.lifted_at IS NULL AND r.ends_at > now()
    AND (EXISTS (SELECT 1 FROM admin.approvals a WHERE a.ref = r.approval_ref AND a.requester_id = admin.current_staff())
      OR r.user_id IN (SELECT user_id FROM admin.accounts_in_scope()))
  FOR UPDATE OF r;
  IF target.ref IS NULL THEN RETURN '{"error": "not_ready"}'; END IF;
  RETURN admin.add_approval('restriction_lift', target.ref, target.user_id, target.incident_ref,
    jsonb_build_object('version', 1, 'reasonCode', reason, 'rationale', rationale), 1, request_id);
END;
$$;

CREATE FUNCTION admin.withdraw_approval(approval text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  WITH done AS (
    UPDATE admin.approvals SET status = 'withdrawn', settled_at = now()
    WHERE ref = approval AND requester_id = admin.current_staff() AND status = 'pending' RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM done)
$$;

-- Carries out an approved proposal exactly as stored. Null, or why it cannot.
CREATE FUNCTION admin.apply_approval(approved admin.approvals) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE content jsonb := approved.payload;
BEGIN
  IF approved.kind = 'restriction' THEN
    PERFORM 1 FROM public.profiles WHERE id = approved.user_id AND account_status = 'active' FOR NO KEY UPDATE;
    IF NOT FOUND THEN RETURN 'subject'; END IF;
    PERFORM 1 FROM admin.security_incidents WHERE ref = approved.case_ref AND status = 'confirmed';
    IF NOT FOUND THEN RETURN 'subject'; END IF;
    INSERT INTO admin.restrictions
      (user_id, account_ref, incident_ref, approval_ref, level, features, reason_code, ends_at)
    VALUES (approved.user_id, approved.subject_ref, approved.case_ref, approved.ref, content ->> 'level',
            ARRAY(SELECT jsonb_array_elements_text(content -> 'features')), content ->> 'reasonCode',
            now() + make_interval(days => (content ->> 'days')::int));
    RETURN NULL;
  ELSIF approved.kind = 'restriction_lift' THEN
    UPDATE admin.restrictions SET lifted_at = now(), lift_reason = content ->> 'reasonCode'
    WHERE ref = approved.subject_ref AND lifted_at IS NULL AND ends_at > now();
    IF NOT FOUND THEN RETURN 'subject'; END IF;
    RETURN NULL;
  END IF;
  RETURN 'subject';
END;
$$;

-- Whether [member] still holds the role that may propose [approval_kind].
CREATE FUNCTION admin.may_propose(member uuid, approval_kind text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM admin.staff WHERE id = member AND status = 'active'
    AND role = CASE WHEN approval_kind IN ('restriction', 'restriction_lift') THEN 'security' ELSE 'super_admin' END)
$$;

-- One approver's answer. The row lock makes decisions on one proposal wait for
-- each other; the last approval needed applies it in the same transaction,
-- after checking that everyone involved still holds their role.
CREATE FUNCTION admin.decide_approval(approval text, seen_hash text, verdict text, reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item admin.approvals; caller uuid := admin.current_staff(); problem text;
BEGIN
  SELECT * INTO item FROM admin.approvals WHERE ref = approval FOR UPDATE;
  IF item.id IS NULL THEN RETURN '{"error": "missing"}'; END IF;
  IF NOT EXISTS (SELECT 1 FROM admin.staff WHERE id = caller AND role = 'super_admin' AND status = 'active') THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  IF item.requester_id = caller THEN RETURN '{"error": "self"}'; END IF;
  IF item.status <> 'pending' OR item.expires_at <= now() THEN RETURN '{"error": "settled"}'; END IF;
  IF item.payload_hash <> seen_hash
     OR item.payload_hash <> encode(sha256(convert_to(item.payload::text, 'UTF8')), 'hex') THEN
    RETURN '{"error": "changed"}';
  END IF;
  INSERT INTO admin.approval_decisions (approval_id, approver_id, decision, reason_code)
  VALUES (item.id, caller, verdict, reason) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN '{"error": "twice"}'; END IF;
  IF verdict = 'reject' THEN
    UPDATE admin.approvals SET status = 'rejected', settled_at = now() WHERE id = item.id;
    RETURN '{"status": "rejected"}';
  END IF;
  IF (SELECT count(*) FROM admin.approval_decisions d JOIN admin.staff s ON s.id = d.approver_id
      WHERE d.approval_id = item.id AND d.decision = 'approve'
        AND s.role = 'super_admin' AND s.status = 'active' AND s.id <> item.requester_id) < item.required THEN
    RETURN '{"status": "pending"}';
  END IF;
  problem := CASE WHEN admin.may_propose(item.requester_id, item.kind) THEN admin.apply_approval(item)
                  ELSE 'requester' END;
  IF problem IS NOT NULL THEN RETURN jsonb_build_object('error', problem); END IF;
  UPDATE admin.approvals SET status = 'applied', settled_at = now() WHERE id = item.id;
  RETURN '{"status": "applied"}';
END;
$$;

-- 7. Which accounts a staff member has a case for ------------------------------

-- Support: their open tickets. Security: their open incidents. Super Admin:
-- the accounts someone else's proposal waits for them to decide on.
CREATE OR REPLACE FUNCTION admin.accounts_in_scope() RETURNS TABLE (user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT t.user_id FROM public.support_tickets t
  WHERE admin.current_staff_role() = 'support'
    AND t.assignee_id = admin.current_staff() AND t.status <> 'closed'
  UNION
  SELECT i.user_id FROM admin.security_incidents i
  WHERE admin.current_staff_role() = 'security' AND i.user_id IS NOT NULL
    AND i.assignee_id = admin.current_staff() AND i.status NOT IN ('dismissed', 'closed')
  UNION
  SELECT a.user_id FROM admin.approvals a
  WHERE admin.current_staff_role() = 'super_admin' AND a.user_id IS NOT NULL
    AND a.requester_id <> admin.current_staff() AND a.status = 'pending' AND a.expires_at > now()
$$;

CREATE OR REPLACE FUNCTION admin.match_account(case_ref text, contact_kind text, contact text) RETURNS varchar
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.ref FROM (
    SELECT t.user_id FROM public.support_tickets t
    WHERE admin.current_staff_role() = 'support'
      AND t.ref = case_ref AND t.assignee_id = admin.current_staff() AND t.status <> 'closed'
    UNION
    SELECT i.user_id FROM admin.security_incidents i
    WHERE admin.current_staff_role() = 'security'
      AND i.ref = case_ref AND i.assignee_id = admin.current_staff() AND i.status NOT IN ('dismissed', 'closed')
  ) mine
  JOIN public.profiles p ON p.id = mine.user_id
  JOIN admin.account_refs r ON r.user_id = p.id
  WHERE (contact_kind = 'email' AND lower(p.email) = lower(contact))
     OR (contact_kind = 'phone' AND p.phone = contact)
$$;

-- 8. Rights ------------------------------------------------------------------

ALTER TABLE admin.service_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin.security_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin.incident_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin.incident_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin.approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin.approval_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin.restrictions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON ALL TABLES IN SCHEMA admin FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA admin FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA admin FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  admin.own_code(), admin.escalate_ticket(text, text, text), admin.open_incident(text, text),
  admin.link_incident_account(text, text, text), admin.incident_signals(text),
  admin.assign_incident(text, text),
  admin.propose_restriction(text, text, text[], text, int, text, uuid),
  admin.propose_lift(text, text, text, uuid),
  admin.withdraw_approval(text), admin.decide_approval(text, text, text, text)
  TO safenet_admin;
GRANT SELECT ON admin.incident_queue, admin.security_workload TO safenet_admin;

GRANT SELECT ON admin.service_counters TO safenet_admin;
CREATE POLICY service_counters_read ON admin.service_counters FOR SELECT TO safenet_admin USING (true);

GRANT SELECT (id, ref, kind, source, ticket_ref, account_ref, summary, status, assignee_id, created_at, updated_at, closed_at),
      UPDATE (status, updated_at, closed_at)
  ON admin.security_incidents TO safenet_admin;
CREATE POLICY security_incidents_assigned ON admin.security_incidents TO safenet_admin
  USING (admin.current_staff_role() = 'security' AND assignee_id = admin.current_staff());
GRANT SELECT, INSERT ON admin.incident_notes, admin.incident_events TO safenet_admin;
CREATE POLICY incident_notes_assigned ON admin.incident_notes TO safenet_admin
  USING (incident_id IN (SELECT id FROM admin.security_incidents))
  WITH CHECK (incident_id IN (SELECT id FROM admin.security_incidents));
CREATE POLICY incident_events_assigned ON admin.incident_events TO safenet_admin
  USING (incident_id IN (SELECT id FROM admin.security_incidents))
  WITH CHECK (incident_id IN (SELECT id FROM admin.security_incidents));

GRANT SELECT (id, ref, kind, subject_ref, case_ref, payload, payload_hash, required, status, requester_id,
              created_at, expires_at, settled_at)
  ON admin.approvals TO safenet_admin;
CREATE POLICY approvals_read ON admin.approvals FOR SELECT TO safenet_admin
  USING (admin.current_staff_role() = 'super_admin' OR requester_id = admin.current_staff());
GRANT SELECT ON admin.approval_decisions TO safenet_admin;
CREATE POLICY approval_decisions_read ON admin.approval_decisions FOR SELECT TO safenet_admin
  USING (approval_id IN (SELECT id FROM admin.approvals));

GRANT SELECT (ref, account_ref, incident_ref, approval_ref, level, features, reason_code, starts_at, ends_at,
              lifted_at, lift_reason)
  ON admin.restrictions TO safenet_admin;
CREATE POLICY restrictions_read ON admin.restrictions FOR SELECT TO safenet_admin
  USING (admin.current_staff_role() = 'super_admin'
    OR (admin.current_staff_role() = 'security' AND (
      account_ref IN (SELECT account_ref FROM admin.security_incidents)
      OR approval_ref IN (SELECT ref FROM admin.approvals))));
