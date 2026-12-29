-- Admin portal foundation: staff, their web sessions and an append-only audit.
--
-- Everything the portal owns lives in its own schema, which the Supabase Data
-- API does not expose. The portal's queries run as `safenet_admin`, a role
-- that can reach only what is granted to it here and in later migrations: it
-- has no right on any public table, so a mistake in the portal's code cannot
-- read a location, a chat or a profile.
CREATE SCHEMA IF NOT EXISTS admin;
REVOKE ALL ON SCHEMA admin FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'safenet_admin') THEN
    CREATE ROLE safenet_admin NOLOGIN NOINHERIT;
  END IF;
  -- The API's connection switches to it for each portal transaction.
  EXECUTE format('GRANT safenet_admin TO %I', current_user);
END;
$$;
GRANT USAGE ON SCHEMA admin TO safenet_admin;

-- Short random codes shown instead of database ids. No 0/O or 1/I/L.
CREATE FUNCTION admin.random_code(prefix text, length int DEFAULT 10)
RETURNS text LANGUAGE sql VOLATILE SET search_path = '' AS $$
  SELECT prefix || '-' || string_agg(
    substr('23456789ABCDEFGHJKMNPQRSTUVWXYZ',
           1 + (get_byte(uuid_send(gen_random_uuid()), 0) % 31), 1), '')
  FROM generate_series(1, length)
$$;

CREATE TABLE admin.staff (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar(20) NOT NULL UNIQUE DEFAULT admin.random_code('NV', 8),
  -- The immutable Supabase Auth user id; null until the invite is accepted.
  auth_subject uuid UNIQUE,
  email varchar(150) NOT NULL,
  display_name varchar(80) NOT NULL,
  role varchar(20) NOT NULL
    CHECK (role IN ('super_admin', 'support', 'security', 'auditor')),
  status varchar(20) NOT NULL DEFAULT 'invited'
    CHECK (status IN ('invited', 'active', 'disabled')),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  activated_at timestamptz(6),
  disabled_at timestamptz(6),
  CONSTRAINT staff_active_has_subject CHECK (status <> 'active' OR auth_subject IS NOT NULL)
);
CREATE UNIQUE INDEX staff_email_key ON admin.staff (lower(email));

CREATE TABLE admin.staff_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id uuid NOT NULL REFERENCES admin.staff(id) ON DELETE CASCADE,
  -- SHA-256 of the one-time token; the token is only ever in the link.
  token_hash varchar(64) NOT NULL UNIQUE,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  expires_at timestamptz(6) NOT NULL,
  used_at timestamptz(6)
);
CREATE INDEX idx_staff_invites_staff ON admin.staff_invites (staff_id);

CREATE TABLE admin.sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash varchar(64) NOT NULL UNIQUE,
  staff_id uuid NOT NULL REFERENCES admin.staff(id) ON DELETE CASCADE,
  -- 'mfa': password checked, may only enrol or verify a second factor.
  stage varchar(10) NOT NULL CHECK (stage IN ('mfa', 'active')),
  -- Supabase owns auth.sessions and deletes its rows, so no foreign key.
  auth_session_id uuid NOT NULL,
  sealed_tokens text NOT NULL,
  mfa_failures smallint NOT NULL DEFAULT 0,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  last_seen_at timestamptz(6) NOT NULL DEFAULT now(),
  expires_at timestamptz(6) NOT NULL,
  step_up_at timestamptz(6),
  ended_at timestamptz(6),
  end_reason varchar(20),
  CONSTRAINT sessions_end_check CHECK ((ended_at IS NULL) = (end_reason IS NULL))
);
CREATE INDEX idx_admin_sessions_staff ON admin.sessions (staff_id) WHERE ended_at IS NULL;
CREATE INDEX idx_admin_sessions_created ON admin.sessions (created_at);

-- Failed sign-ins per address (as a keyed hash), to slow password guessing.
CREATE TABLE admin.login_throttles (
  key_hash varchar(64) PRIMARY KEY,
  failures smallint NOT NULL,
  window_ends_at timestamptz(6) NOT NULL
);

-- What staff did. Never request bodies, search terms, support text or any
-- personal value: only codes. Each row carries the hash of the one before it.
CREATE SEQUENCE admin.audit_logs_id_seq;
CREATE TABLE admin.audit_logs (
  id bigint PRIMARY KEY,
  at timestamptz(6) NOT NULL DEFAULT now(),
  staff_id uuid,
  staff_code varchar(20),
  staff_role varchar(20),
  action varchar(60) NOT NULL,
  object_type varchar(40),
  object_ref varchar(60),
  case_ref varchar(60),
  reason_code varchar(40),
  result varchar(10) NOT NULL CHECK (result IN ('ok', 'denied', 'failed')),
  approver_code varchar(20),
  correlation_id varchar(128),
  previous_hash varchar(64) NOT NULL,
  hash varchar(64) NOT NULL
);
CREATE INDEX idx_audit_logs_at ON admin.audit_logs (at DESC, id DESC);
CREATE INDEX idx_audit_logs_staff ON admin.audit_logs (staff_id, id DESC);
CREATE INDEX idx_audit_logs_case ON admin.audit_logs (case_ref, id DESC) WHERE case_ref IS NOT NULL;

CREATE FUNCTION admin.audit_hash(entry admin.audit_logs)
RETURNS varchar LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT encode(sha256(convert_to(concat_ws('|',
    entry.previous_hash, entry.id, extract(epoch FROM entry.at),
    coalesce(entry.staff_id::text, '-'), coalesce(entry.staff_code, '-'),
    coalesce(entry.staff_role, '-'), entry.action,
    coalesce(entry.object_type, '-'), coalesce(entry.object_ref, '-'),
    coalesce(entry.case_ref, '-'), coalesce(entry.reason_code, '-'),
    entry.result, coalesce(entry.approver_code, '-'),
    coalesce(entry.correlation_id, '-')), 'UTF8')), 'hex')
$$;

CREATE FUNCTION admin.chain_audit_log() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  -- One writer at a time, so ids and hashes follow the same order.
  PERFORM pg_advisory_xact_lock(7265732001);
  NEW.id := nextval('admin.audit_logs_id_seq');
  NEW.at := clock_timestamp();
  NEW.previous_hash := coalesce(
    (SELECT hash FROM admin.audit_logs ORDER BY id DESC LIMIT 1), 'start');
  NEW.hash := admin.audit_hash(NEW);
  RETURN NEW;
END;
$$;
CREATE TRIGGER audit_logs_chain BEFORE INSERT ON admin.audit_logs
  FOR EACH ROW EXECUTE FUNCTION admin.chain_audit_log();

-- Nobody edits the audit, the table's owner included. Old rows leave only
-- through admin.purge_audit_logs.
CREATE FUNCTION admin.keep_audit_log() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('admin.audit_purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'The admin audit is append-only' USING ERRCODE = '42501';
END;
$$;
CREATE TRIGGER audit_logs_keep_rows BEFORE UPDATE OR DELETE ON admin.audit_logs
  FOR EACH ROW EXECUTE FUNCTION admin.keep_audit_log();
CREATE TRIGGER audit_logs_keep_table BEFORE TRUNCATE ON admin.audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION admin.keep_audit_log();

CREATE FUNCTION admin.purge_audit_logs(older_than timestamptz) RETURNS integer
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE removed integer;
BEGIN
  IF older_than > now() - interval '90 days' THEN
    RAISE EXCEPTION 'The admin audit is kept for at least 90 days';
  END IF;
  PERFORM set_config('admin.audit_purge', 'on', true);
  DELETE FROM admin.audit_logs WHERE at < older_than;
  GET DIAGNOSTICS removed = ROW_COUNT;
  PERFORM set_config('admin.audit_purge', 'off', true);
  RETURN removed;
END;
$$;

-- The first row whose hash or link no longer fits, or null when all do.
CREATE FUNCTION admin.first_broken_audit_log() RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT id FROM (
    SELECT log.id, log.hash <> admin.audit_hash(log) AS changed,
           lag(log.hash) OVER (ORDER BY log.id) AS expected, log.previous_hash
    FROM admin.audit_logs log
  ) chain
  WHERE changed OR (expected IS NOT NULL AND expected <> previous_hash)
  ORDER BY id LIMIT 1
$$;

-- Whether a Supabase Auth session still stands and passed a second factor.
CREATE FUNCTION admin.auth_session_is_strong(session uuid, subject uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.sessions s
    WHERE s.id = session AND s.user_id = subject AND s.aal::text = 'aal2'
      AND (s.not_after IS NULL OR s.not_after > now())
  ) AND EXISTS (
    SELECT 1 FROM auth.mfa_factors f
    WHERE f.user_id = subject AND f.status::text = 'verified'
  )
$$;

ALTER TABLE admin.staff ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin.staff_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin.login_throttles ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin.audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON ALL TABLES IN SCHEMA admin FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA admin FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA admin FROM PUBLIC, anon, authenticated;

-- The portal reads the audit and adds to it; staff names without the address
-- or the sign-in identity. Sessions and invites stay out of its reach.
GRANT SELECT, INSERT ON admin.audit_logs TO safenet_admin;
GRANT SELECT (id, code, display_name, role, status, created_at, activated_at, disabled_at)
  ON admin.staff TO safenet_admin;
GRANT EXECUTE ON FUNCTION admin.first_broken_audit_log() TO safenet_admin;
CREATE POLICY audit_logs_read ON admin.audit_logs FOR SELECT TO safenet_admin USING (true);
CREATE POLICY audit_logs_add ON admin.audit_logs FOR INSERT TO safenet_admin WITH CHECK (true);
CREATE POLICY staff_read ON admin.staff FOR SELECT TO safenet_admin USING (true);

-- Prisma's own table was created with Supabase's default grants, which let
-- the app's public key read and change the migration history.
DO $$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    REVOKE ALL ON public._prisma_migrations FROM anon, authenticated;
  END IF;
END;
$$;
