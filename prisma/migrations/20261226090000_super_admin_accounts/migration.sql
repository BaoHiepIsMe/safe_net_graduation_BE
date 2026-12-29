-- A Super Admin may list every account, still masked. Decided by the project's
-- owner on 26/12/2026; before, only accounts of a waiting proposal showed.
-- Support and Security keep to the cases assigned to them.

-- 1. Every account has a code, not only those with a case ----------------------

INSERT INTO admin.account_refs (user_id)
SELECT id FROM public.profiles WHERE account_status NOT IN ('deleted', 'staff')
ON CONFLICT DO NOTHING;

-- Never a reason for a sign-up to fail: a code already taken is skipped, and
-- account_ref_of still makes one when it is needed.
CREATE FUNCTION admin.give_account_ref() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO admin.account_refs (user_id) VALUES (NEW.id) ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;
CREATE TRIGGER profiles_give_account_ref
AFTER INSERT ON public.profiles
FOR EACH ROW EXECUTE FUNCTION admin.give_account_ref();

-- 2. Who sees which account ----------------------------------------------------

-- Support: their open tickets. Security: their open incidents. Super Admin:
-- everyone but erased accounts. masked_accounts leaves out staff and hides
-- the address and the number.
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
  SELECT p.id FROM public.profiles p
  WHERE admin.current_staff_role() = 'super_admin' AND p.account_status <> 'deleted'
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA admin FROM PUBLIC, anon, authenticated;
