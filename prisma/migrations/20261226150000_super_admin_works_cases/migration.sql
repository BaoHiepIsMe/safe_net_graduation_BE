-- A Super Admin may do the work of Support and Security on every case, without
-- it being assigned first. Decided by the project's owner on 26/12/2026.
-- What stays: a proposal needs another Super Admin's approval, comments carry
-- no name, and nothing here reaches location, cameras, messages or families.

-- 1. Whose case it is ----------------------------------------------------------

CREATE FUNCTION admin.handles_support(assignee uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE admin.current_staff_role()
    WHEN 'super_admin' THEN true
    WHEN 'support' THEN coalesce(assignee = admin.current_staff(), false)
    ELSE false END
$$;

CREATE FUNCTION admin.handles_security(assignee uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE admin.current_staff_role()
    WHEN 'super_admin' THEN true
    WHEN 'security' THEN coalesce(assignee = admin.current_staff(), false)
    ELSE false END
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA admin FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION admin.handles_support(uuid), admin.handles_security(uuid) TO safenet_admin;

-- Messages, notes and events follow the ticket or incident they belong to.
ALTER POLICY rating_feedback_assigned ON admin.rating_feedback USING (admin.handles_support(assignee_id));
ALTER POLICY support_tickets_assigned ON public.support_tickets USING (admin.handles_support(assignee_id));
ALTER POLICY security_incidents_assigned ON admin.security_incidents USING (admin.handles_security(assignee_id));

-- 2. Support's work ------------------------------------------------------------

CREATE OR REPLACE FUNCTION admin.escalate_ticket(ticket text, incident_kind text, incident_summary text) RETURNS varchar
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE source public.support_tickets; incident admin.security_incidents; about_author boolean;
BEGIN
  SELECT * INTO source FROM public.support_tickets t
  WHERE t.ref = ticket AND admin.handles_support(t.assignee_id) AND t.status <> 'closed'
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

-- The code of an account from its exact address or number. Support and Security
-- name a case it belongs to; a Super Admin may leave the case out.
CREATE OR REPLACE FUNCTION admin.match_account(case_ref text, contact_kind text, contact text) RETURNS varchar
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.ref FROM (
    SELECT p.id AS user_id FROM public.profiles p
    WHERE admin.current_staff_role() = 'super_admin' AND case_ref IS NULL
      AND p.account_status NOT IN ('deleted', 'staff')
    UNION
    SELECT t.user_id FROM public.support_tickets t
    WHERE admin.handles_support(t.assignee_id) AND t.ref = case_ref AND t.status <> 'closed'
    UNION
    SELECT i.user_id FROM admin.security_incidents i
    WHERE admin.handles_security(i.assignee_id) AND i.ref = case_ref
      AND i.status NOT IN ('dismissed', 'closed')
  ) mine
  JOIN public.profiles p ON p.id = mine.user_id
  JOIN admin.account_refs r ON r.user_id = p.id
  WHERE (contact_kind = 'email' AND lower(p.email) = lower(contact))
     OR (contact_kind = 'phone' AND p.phone = contact)
$$;

-- 3. Security's work -----------------------------------------------------------

-- A Super Admin's own finding goes to Security when there is someone.
CREATE OR REPLACE FUNCTION admin.open_incident(incident_kind text, incident_summary text) RETURNS varchar
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE incident admin.security_incidents;
BEGIN
  IF coalesce(admin.current_staff_role(), '') NOT IN ('security', 'super_admin') THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  INSERT INTO admin.security_incidents (kind, source, summary, assignee_id)
  VALUES (incident_kind, 'signal', incident_summary,
          CASE admin.current_staff_role() WHEN 'security' THEN admin.current_staff() ELSE admin.next_security() END)
  RETURNING * INTO incident;
  INSERT INTO admin.incident_events (incident_id, kind, detail, staff_code)
  VALUES (incident.id, 'opened', incident_kind, admin.own_code());
  RETURN incident.ref;
END;
$$;

CREATE OR REPLACE FUNCTION admin.link_incident_account(incident text, contact_kind text, contact text) RETURNS varchar
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE case_id uuid; author uuid; found uuid; code varchar;
BEGIN
  SELECT i.id, t.user_id INTO case_id, author
  FROM admin.security_incidents i JOIN public.support_tickets t ON t.ref = i.ticket_ref
  WHERE i.ref = incident AND admin.handles_security(i.assignee_id)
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

CREATE OR REPLACE FUNCTION admin.incident_signals(incident text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'failedCodes', CASE WHEN failed = 0 THEN 'none' WHEN failed < 5 THEN 'some' ELSE 'many' END,
    'requestedCodes', CASE WHEN asked = 0 THEN 'none' WHEN asked < 5 THEN 'some' ELSE 'many' END)
  FROM (
    SELECT coalesce(sum(c.failed_attempts), 0) AS failed, count(c.id) AS asked
    FROM admin.security_incidents i
    LEFT JOIN public.login_challenges c
      ON c.user_id = i.user_id AND c.created_at > now() - interval '24 hours'
    WHERE i.ref = incident AND admin.handles_security(i.assignee_id) AND i.user_id IS NOT NULL
    GROUP BY i.id
  ) totals
$$;

CREATE OR REPLACE FUNCTION admin.propose_restriction(
  incident text, restriction_level text, only_features text[], reason text, days int, rationale text, request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE about admin.security_incidents; made jsonb;
BEGIN
  SELECT i.* INTO about FROM admin.security_incidents i JOIN public.profiles p ON p.id = i.user_id
  WHERE i.ref = incident AND admin.handles_security(i.assignee_id) AND i.status = 'confirmed' AND i.kind <> 'appeal'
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

CREATE OR REPLACE FUNCTION admin.propose_lift(restriction text, reason text, rationale text, request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE target admin.restrictions;
BEGIN
  SELECT r.* INTO target FROM admin.restrictions r
  WHERE r.ref = restriction AND admin.current_staff_role() IN ('security', 'super_admin')
    AND r.lifted_at IS NULL AND r.ends_at > now()
    AND (EXISTS (SELECT 1 FROM admin.approvals a WHERE a.ref = r.approval_ref AND a.requester_id = admin.current_staff())
      OR r.user_id IN (SELECT user_id FROM admin.accounts_in_scope()))
  FOR UPDATE OF r;
  IF target.ref IS NULL THEN RETURN '{"error": "not_ready"}'; END IF;
  RETURN admin.add_approval('restriction_lift', target.ref, target.user_id, target.incident_ref,
    jsonb_build_object('version', 1, 'reasonCode', reason, 'rationale', rationale), 1, request_id);
END;
$$;

-- Whether [member] still holds a role that may propose [approval_kind].
CREATE OR REPLACE FUNCTION admin.may_propose(member uuid, approval_kind text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM admin.staff WHERE id = member AND status = 'active'
    AND (role = 'super_admin' OR (role = 'security' AND approval_kind IN ('restriction', 'restriction_lift'))))
$$;
