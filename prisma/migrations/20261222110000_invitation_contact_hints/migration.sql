-- Only the masked channel supplied by the sender. Older invitations stay NULL.
ALTER TABLE public.family_members
  ADD COLUMN invitation_phone_hint varchar(7),
  ADD COLUMN invitation_email_hint varchar(160),
  ADD CONSTRAINT family_members_invitation_hint_check CHECK (
    num_nonnulls(invitation_phone_hint, invitation_email_hint) <= 1
    AND (invitation_phone_hint IS NULL OR invitation_phone_hint ~ '^[*]{3}[0-9]{4}$')
    AND (invitation_email_hint IS NULL OR invitation_email_hint ~ '^[^@]{0,2}[*]{3}@[^@]+$')
  );
