-- Who works here and as what. A Super Admin proposes, another decides, and
-- the database applies it. Work of someone who lost their role goes back to
-- the queue by itself: see admin.assign_waiting_support_work and
-- admin.assign_waiting_incidents.

-- Who chose this person's address, for good, and who proposed the role they
-- have now. Two people tied this way cannot approve each other's staff changes,
-- so a second account made by the same person gives them no second vote.
ALTER TABLE admin.staff
  ADD COLUMN invited_by uuid REFERENCES admin.staff(id),
  ADD COLUMN sponsor_id uuid REFERENCES admin.staff(id);

-- Links made by the portal are mailed to the invited address only; nobody who
-- proposed or approved sees them. 'none': handed over by the operator's tool.
ALTER TABLE admin.staff_invites
  ADD COLUMN mail_state varchar(10) NOT NULL DEFAULT 'none'
    CHECK (mail_state IN ('none', 'pending', 'sent', 'failed')),
  ADD COLUMN mail_attempts smallint NOT NULL DEFAULT 0;
CREATE INDEX idx_staff_invites_mail ON admin.staff_invites (created_at) WHERE mail_state = 'pending';

CREATE FUNCTION admin.is_related(one uuid, other uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM admin.staff
    WHERE (id = one AND other IN (invited_by, sponsor_id)) OR (id = other AND one IN (invited_by, sponsor_id)))
$$;

-- One mailbox however its address is written: "an+2@x.vn" is "an@x.vn".
CREATE FUNCTION admin.mailbox(address text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT regexp_replace(split_part(lower(address), '@', 1), '\+.*$', '') || '@' || split_part(lower(address), '@', 2)
$$;

-- The hash is of nothing anyone knows; the worker replaces it with that of a
-- fresh token at the moment it mails the link.
CREATE FUNCTION admin.queue_staff_invite(member uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE admin.staff_invites SET expires_at = now(), mail_state = 'none'
  WHERE staff_id = member AND used_at IS NULL AND expires_at > now();
  INSERT INTO admin.staff_invites (staff_id, token_hash, expires_at, mail_state)
  VALUES (member, encode(sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())), 'hex'),
          now() + interval '48 hours', 'pending');
END;
$$;

-- What a disabled person can still do: nothing, from the next request on.
CREATE FUNCTION admin.end_staff_access(member uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  UPDATE admin.sessions SET ended_at = now(), end_reason = 'staff_changed'
  WHERE staff_id = member AND ended_at IS NULL;
  UPDATE admin.staff_invites SET expires_at = now(), mail_state = 'none'
  WHERE staff_id = member AND used_at IS NULL AND expires_at > now();
$$;

CREATE FUNCTION admin.propose_staff_invite(address text, member_name text, member_role text, request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE subject text;
BEGIN
  IF admin.current_staff_role() IS DISTINCT FROM 'super_admin' THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(7265732002);
  -- A repeated request must come out as the same proposal.
  SELECT subject_ref INTO subject FROM admin.approvals
  WHERE requester_id = admin.current_staff() AND client_request_id = request_id;
  IF subject IS NULL THEN
    IF EXISTS (SELECT 1 FROM admin.staff WHERE admin.mailbox(email) = admin.mailbox(address)) THEN
      RETURN '{"error": "known"}';
    END IF;
    IF EXISTS (SELECT 1 FROM admin.approvals WHERE kind = 'staff_change' AND status = 'pending' AND expires_at > now()
               AND payload ->> 'change' = 'invite'
               AND admin.mailbox(payload ->> 'email') = admin.mailbox(address)) THEN
      RETURN '{"error": "pending"}';
    END IF;
    subject := admin.random_code('NV', 8);
  END IF;
  RETURN admin.add_approval('staff_change', subject, NULL, NULL, jsonb_build_object(
    'version', 1, 'change', 'invite', 'email', address, 'displayName', member_name, 'role', member_role), 1, request_id);
END;
$$;

-- [change]: role, disable or restore. [detail]: the new role, or why.
CREATE FUNCTION admin.propose_staff_change(member text, change text, detail text, request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE person admin.staff; content jsonb; known jsonb;
BEGIN
  IF admin.current_staff_role() IS DISTINCT FROM 'super_admin' THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO person FROM admin.staff WHERE code = member;
  IF person.id IS NULL THEN RETURN '{"error": "missing"}'; END IF;
  IF person.id = admin.current_staff() THEN RETURN '{"error": "own"}'; END IF;
  -- Sent again after the change was made: still the proposal it was.
  SELECT payload INTO known FROM admin.approvals
  WHERE requester_id = admin.current_staff() AND client_request_id = request_id AND subject_ref = member;
  IF known IS NOT NULL THEN
    IF known ->> 'change' <> change
       OR coalesce(known ->> 'to', known ->> 'reasonCode') IS DISTINCT FROM detail THEN
      RETURN '{"error": "reused"}';
    END IF;
    content := known;
  ELSIF change = 'role' AND person.status <> 'disabled' AND person.role <> detail THEN
    content := jsonb_build_object('version', 1, 'change', 'role', 'from', person.role, 'to', detail);
  ELSIF change = 'disable' AND person.status <> 'disabled' THEN
    content := jsonb_build_object('version', 1, 'change', 'disable', 'role', person.role, 'reasonCode', detail);
  ELSIF change = 'restore' AND person.status = 'disabled' THEN
    content := jsonb_build_object('version', 1, 'change', 'restore', 'role', person.role);
  ELSE
    RETURN '{"error": "stale"}';
  END IF;
  RETURN admin.add_approval('staff_change', person.code, NULL, NULL, content, 1, request_id);
END;
$$;

-- Taking rights away does not wait for a second person, except from a Super
-- Admin. Null, or why not.
CREATE FUNCTION admin.disable_staff(member text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE person admin.staff;
BEGIN
  IF admin.current_staff_role() IS DISTINCT FROM 'super_admin' THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(7265732002);
  SELECT * INTO person FROM admin.staff WHERE code = member FOR NO KEY UPDATE;
  IF person.id IS NULL THEN RETURN 'missing'; END IF;
  IF person.id = admin.current_staff() THEN RETURN 'own'; END IF;
  IF person.role = 'super_admin' THEN RETURN 'needs_approval'; END IF;
  IF person.status = 'disabled' THEN RETURN 'stale'; END IF;
  UPDATE admin.staff SET status = 'disabled', disabled_at = now() WHERE id = person.id;
  PERFORM admin.end_staff_access(person.id);
  RETURN NULL;
END;
$$;

CREATE FUNCTION admin.resend_staff_invite(member text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE person uuid;
BEGIN
  IF admin.current_staff_role() IS DISTINCT FROM 'super_admin' THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT id INTO person FROM admin.staff WHERE code = member AND status = 'invited' FOR NO KEY UPDATE;
  IF person IS NULL THEN RETURN false; END IF;
  PERFORM admin.queue_staff_invite(person);
  RETURN true;
END;
$$;

-- Null, or why it cannot be done. Only admin.decide_approval calls this, one
-- decision at a time, so two at once cannot leave fewer than two Super Admins.
CREATE FUNCTION admin.apply_staff_change(approved admin.approvals) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE content jsonb := approved.payload; change text := approved.payload ->> 'change'; person admin.staff; made uuid;
BEGIN
  IF change = 'invite' THEN
    IF EXISTS (SELECT 1 FROM admin.staff WHERE admin.mailbox(email) = admin.mailbox(content ->> 'email')) THEN
      RETURN 'subject';
    END IF;
    INSERT INTO admin.staff (code, email, display_name, role, invited_by, sponsor_id)
    VALUES (approved.subject_ref, content ->> 'email', content ->> 'displayName', content ->> 'role',
            approved.requester_id, approved.requester_id)
    ON CONFLICT DO NOTHING RETURNING id INTO made;
    IF made IS NULL THEN RETURN 'subject'; END IF;
    PERFORM admin.queue_staff_invite(made);
    RETURN NULL;
  END IF;

  SELECT * INTO person FROM admin.staff WHERE code = approved.subject_ref FOR NO KEY UPDATE;
  IF person.id IS NULL OR person.id = approved.requester_id THEN RETURN 'subject'; END IF;
  IF change IN ('role', 'disable') AND person.role = 'super_admin' AND person.status = 'active'
     AND (SELECT count(*) FROM admin.staff
          WHERE role = 'super_admin' AND status = 'active' AND id <> person.id) < 2 THEN
    RETURN 'last_super_admins';
  END IF;
  IF change = 'role' AND person.status <> 'disabled' AND person.role = content ->> 'from' THEN
    UPDATE admin.staff SET role = content ->> 'to', sponsor_id = approved.requester_id WHERE id = person.id;
    UPDATE admin.sessions SET ended_at = now(), end_reason = 'staff_changed'
    WHERE staff_id = person.id AND ended_at IS NULL;
  ELSIF change = 'disable' AND person.status <> 'disabled' AND person.role = content ->> 'role' THEN
    UPDATE admin.staff SET status = 'disabled', disabled_at = now() WHERE id = person.id;
    PERFORM admin.end_staff_access(person.id);
  ELSIF change = 'restore' AND person.status = 'disabled' AND person.role = content ->> 'role' THEN
    UPDATE admin.staff SET disabled_at = NULL, sponsor_id = approved.requester_id,
      status = CASE WHEN auth_subject IS NULL THEN 'invited' ELSE 'active' END
    WHERE id = person.id;
    IF person.auth_subject IS NULL THEN PERFORM admin.queue_staff_invite(person.id); END IF;
  ELSE
    RETURN 'subject';
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION admin.apply_approval(approved admin.approvals) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE content jsonb := approved.payload; news admin.announcements;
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
  ELSIF approved.kind = 'announcement' THEN
    SELECT * INTO news FROM admin.announcements WHERE ref = approved.subject_ref FOR UPDATE;
    IF news.status IS DISTINCT FROM 'draft' OR admin.announcement_content(news) <> content THEN RETURN 'subject'; END IF;
    IF news.send_at <= now() THEN RETURN 'late'; END IF;
    UPDATE admin.announcements SET status = 'scheduled', approval_ref = approved.ref, updated_at = now()
    WHERE id = news.id;
    RETURN NULL;
  ELSIF approved.kind = 'staff_change' THEN
    RETURN admin.apply_staff_change(approved);
  END IF;
  RETURN 'subject';
END;
$$;

CREATE OR REPLACE FUNCTION admin.decide_approval(approval text, seen_hash text, verdict text, reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item admin.approvals; caller uuid := admin.current_staff(); problem text;
BEGIN
  -- One decision at a time: what is read below about the approver, the
  -- proposer and the number of Super Admins stays true until it is applied.
  PERFORM pg_advisory_xact_lock(7265732002);
  IF NOT EXISTS (SELECT 1 FROM admin.staff WHERE id = caller AND role = 'super_admin' AND status = 'active') THEN
    RETURN '{"error": "not_allowed"}';
  END IF;
  SELECT * INTO item FROM admin.approvals WHERE ref = approval FOR UPDATE;
  IF item.id IS NULL THEN RETURN '{"error": "missing"}'; END IF;
  IF item.requester_id = caller THEN RETURN '{"error": "self"}'; END IF;
  IF item.kind = 'staff_change' THEN
    IF EXISTS (SELECT 1 FROM admin.staff WHERE id = caller AND code = item.subject_ref) THEN
      RETURN '{"error": "self"}';
    END IF;
    IF admin.is_related(caller, item.requester_id) THEN RETURN '{"error": "related"}'; END IF;
  END IF;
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

-- Where the last invitation of each person stands, without the address.
CREATE VIEW admin.staff_invitations AS
  SELECT DISTINCT ON (i.staff_id) i.staff_id, i.mail_state, i.expires_at
  FROM admin.staff_invites i JOIN admin.staff s ON s.id = i.staff_id AND s.status = 'invited'
  WHERE admin.current_staff_role() = 'super_admin'
  ORDER BY i.staff_id, i.created_at DESC;

REVOKE ALL ON ALL TABLES IN SCHEMA admin FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA admin FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA admin FROM PUBLIC, anon, authenticated;

GRANT SELECT (invited_by, sponsor_id) ON admin.staff TO safenet_admin;
GRANT SELECT ON admin.staff_invitations TO safenet_admin;
GRANT EXECUTE ON FUNCTION
  admin.propose_staff_invite(text, text, text, uuid), admin.propose_staff_change(text, text, text, uuid),
  admin.disable_staff(text), admin.resend_staff_invite(text)
  TO safenet_admin;
