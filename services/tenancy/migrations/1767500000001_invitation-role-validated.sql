-- Validates the check of the migration before this one, without blocking reads or writes.
ALTER TABLE invitations VALIDATE CONSTRAINT invitations_one_role;
