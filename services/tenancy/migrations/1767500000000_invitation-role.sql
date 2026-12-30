-- The role an invitation offers (docs/adr/0052): a system role by key, or a role of the tenant by its
-- id in the access service, which owns roles; so no foreign key. Both NULL: the invitation offers no
-- role, as every one before this migration. The app role may insert them (its table-level INSERT) and
-- never change them (it may update only the columns that use an invitation up).
ALTER TABLE invitations
  ADD COLUMN system_role text,
  ADD COLUMN role_id uuid;

-- Not checked for the rows there are (they hold NULLs), so the table is locked for a moment only; the
-- next migration validates them.
ALTER TABLE invitations
  ADD CONSTRAINT invitations_one_role CHECK (
    num_nonnulls(system_role, role_id) <= 1
    AND (system_role IS NULL OR system_role ~ '^[a-z][a-z0-9-]{0,62}$')
  ) NOT VALID;
