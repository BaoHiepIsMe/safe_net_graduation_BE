-- A Super Admin may also send a guide for any open support request. Decided by
-- the project's owner on 26/12/2026. Unchanged: it goes to the account's own
-- saved address only, once a day for each kind, and never holds a code or link.
CREATE OR REPLACE FUNCTION admin.queue_guidance(case_ref text, guidance text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE account uuid; address text; verified boolean;
BEGIN
  SELECT p.id, p.email, p.email_verified_at IS NOT NULL INTO account, address, verified
  FROM public.support_tickets t JOIN public.profiles p ON p.id = t.user_id
  WHERE admin.handles_support(t.assignee_id) AND t.ref = case_ref
    AND t.status <> 'closed'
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
