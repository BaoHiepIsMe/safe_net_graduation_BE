-- Announcements to every user of the app: written by one Super Admin, approved
-- by another, sent once by the worker. There is no column for choosing who
-- gets one, on purpose.

CREATE TABLE admin.announcements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref varchar(20) NOT NULL UNIQUE DEFAULT admin.random_code('TB'),
  category varchar(20) NOT NULL
    CHECK (category IN ('maintenance', 'app_update', 'security', 'guide')),
  title_vi varchar(80) NOT NULL,
  body_vi varchar(600) NOT NULL,
  title_en varchar(80) NOT NULL,
  body_en varchar(600) NOT NULL,
  -- A screen of the app. Never a web address.
  link varchar(10) CHECK (link IN ('help', 'support')),
  -- Null: as soon as it is approved.
  send_at timestamptz(0),
  -- draft > scheduled > sending > sent, or cancelled before sending starts.
  status varchar(10) NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'scheduled', 'sending', 'sent', 'cancelled')),
  author_id uuid NOT NULL REFERENCES admin.staff(id),
  approval_ref varchar(20) UNIQUE,
  -- Changes with every edit, so that nobody overwrites what they did not see.
  revision int NOT NULL DEFAULT 1,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  started_at timestamptz(6),
  finished_at timestamptz(6),
  -- How far sending got: recipients are taken in the order of their id.
  sent_through uuid,
  recipients int NOT NULL DEFAULT 0,
  CONSTRAINT announcements_approved_check
    CHECK (status IN ('draft', 'cancelled') OR approval_ref IS NOT NULL),
  CONSTRAINT announcements_finished_check
    CHECK ((status IN ('sent', 'cancelled')) = (finished_at IS NOT NULL))
);
CREATE INDEX idx_announcements_created ON admin.announcements (created_at DESC);
CREATE INDEX idx_announcements_due ON admin.announcements (status, send_at);

-- What people approve, and what is compared again before every batch.
CREATE FUNCTION admin.announcement_content(item admin.announcements) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT jsonb_build_object('version', 1, 'category', item.category,
    'titleVi', item.title_vi, 'bodyVi', item.body_vi, 'titleEn', item.title_en, 'bodyEn', item.body_en,
    'link', item.link,
    'sendAt', to_char(item.send_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
$$;

CREATE FUNCTION admin.has_pending_approval(subject text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM admin.approvals
    WHERE subject_ref = subject AND status = 'pending' AND expires_at > now())
$$;

CREATE FUNCTION admin.submit_announcement(announcement text, seen_revision int, request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item admin.announcements;
BEGIN
  IF admin.current_staff_role() IS DISTINCT FROM 'super_admin' THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO item FROM admin.announcements WHERE ref = announcement FOR UPDATE;
  IF item.id IS NULL THEN RETURN '{"error": "missing"}'; END IF;
  IF item.status <> 'draft' OR item.revision <> seen_revision THEN RETURN '{"error": "stale"}'; END IF;
  IF item.send_at <= now() THEN RETURN '{"error": "late"}'; END IF;
  RETURN admin.add_approval('announcement', item.ref, NULL, NULL, admin.announcement_content(item), 1, request_id);
END;
$$;

-- Until the first batch only; it also takes back a waiting proposal.
CREATE FUNCTION admin.cancel_announcement(announcement text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF admin.current_staff_role() IS DISTINCT FROM 'super_admin' THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  UPDATE admin.announcements SET status = 'cancelled', finished_at = now(), updated_at = now()
  WHERE ref = announcement AND status IN ('draft', 'scheduled');
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE admin.approvals SET status = 'withdrawn', settled_at = now()
  WHERE kind = 'announcement' AND subject_ref = announcement AND status = 'pending';
  RETURN true;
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
  END IF;
  RETURN 'subject';
END;
$$;

-- Totals of one announcement, for Super Admins. Nobody is named.
CREATE FUNCTION admin.announcement_figures(announcement text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'recipients', a.recipients,
    'pushesAccepted', (count(d.id) FILTER (WHERE d.status = 'sent'))::int,
    'pushesFailed', (count(d.id) FILTER (WHERE d.status = 'failed'))::int,
    'pushesWaiting', (count(d.id) FILTER (WHERE d.status = 'pending'))::int)
  FROM admin.announcements a
  LEFT JOIN public.notifications n ON n.related_table = 'admin_announcement' AND n.related_id = a.id
  LEFT JOIN public.notification_deliveries d ON d.notification_id = n.id
  WHERE a.ref = announcement AND admin.current_staff_role() = 'super_admin'
  GROUP BY a.id
$$;
CREATE INDEX idx_notifications_announcement ON public.notifications (related_id)
  WHERE related_table = 'admin_announcement';

-- Push results of the last day for the health page. Nobody is named.
CREATE FUNCTION admin.push_health() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'accepted', (count(*) FILTER (WHERE status = 'sent'))::int,
    'failed', (count(*) FILTER (WHERE status = 'failed'))::int,
    'lastAt', max(last_attempt_at))
  FROM public.notification_deliveries
  WHERE admin.current_staff() IS NOT NULL AND created_at > now() - interval '24 hours'
$$;

ALTER TABLE admin.announcements ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON ALL TABLES IN SCHEMA admin FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA admin FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA admin FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  -- For the code of a new draft.
  admin.random_code(text, int),
  admin.has_pending_approval(text), admin.submit_announcement(text, int, uuid),
  admin.cancel_announcement(text), admin.announcement_figures(text), admin.push_health()
  TO safenet_admin;
GRANT SELECT (id, ref, category, title_vi, body_vi, title_en, body_en, link, send_at, status, author_id,
              approval_ref, revision, created_at, updated_at, started_at, finished_at),
      INSERT (category, title_vi, body_vi, title_en, body_en, link, send_at, author_id),
      UPDATE (category, title_vi, body_vi, title_en, body_en, link, send_at, revision, updated_at)
  ON admin.announcements TO safenet_admin;
CREATE POLICY announcements_read ON admin.announcements FOR SELECT TO safenet_admin
  USING (admin.current_staff_role() = 'super_admin');
CREATE POLICY announcements_write ON admin.announcements FOR INSERT TO safenet_admin
  WITH CHECK (admin.current_staff_role() = 'super_admin' AND author_id = admin.current_staff());
-- Never while someone may be reading it to approve it, nor afterwards.
CREATE POLICY announcements_edit ON admin.announcements FOR UPDATE TO safenet_admin
  USING (admin.current_staff_role() = 'super_admin' AND status = 'draft'
    AND NOT admin.has_pending_approval(ref));
