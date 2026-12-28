-- Invitations to a tenant by email (docs/adr/0035). An invitation holds a seat of the plan's member
-- limit while it is open (neither accepted nor withdrawn) and not expired. Its secret is never
-- stored: only its SHA-256 hash, so a copy of the table opens no tenant. The address is the one the
-- invitation went to, in lowercase; the user who accepts must have it as their verified address.
CREATE TABLE invitations (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL,
  email text NOT NULL CHECK (
    char_length(email) BETWEEN 3 AND 254
    AND email = lower(email)
    AND email ~ '^[^@[:space:]]+@[^@[:space:]]+$'
  ),
  token_hash bytea NOT NULL CHECK (octet_length(token_hash) = 32),
  -- The member who invited (Keycloak's sub).
  invited_by text NOT NULL CHECK (char_length(invited_by) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
  accepted_at timestamptz,
  accepted_by text CHECK (char_length(accepted_by) BETWEEN 1 AND 255),
  revoked_at timestamptz,
  revoked_by text CHECK (char_length(revoked_by) BETWEEN 1 AND 255),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, token_hash),
  CHECK ((accepted_at IS NULL) = (accepted_by IS NULL)),
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL)),
  -- Used once: accepted or withdrawn, never both.
  CHECK (accepted_at IS NULL OR revoked_at IS NULL)
);

-- The open invitations of a tenant: the seats they hold, the list, one per address. Not unique: an
-- expired invitation is no longer open, and expiry depends on the time, which an index cannot know.
-- One open invitation per address is kept by the service, under the tenant row's lock.
CREATE INDEX invitations_open_idx ON invitations (tenant_id, email, expires_at)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

ALTER TABLE invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE invitations FORCE ROW LEVEL SECURITY;
-- Only in the tenant's own transaction. Accepting finds the tenant from the link, which names it,
-- so no policy reads across tenants.
CREATE POLICY invitations_tenant_isolation ON invitations
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- The app role (`<service>_app`, next to the `<service>_migrator` running this) inserts and reads
-- invitations, and only marks them accepted or withdrawn: it can neither reopen one, nor change its
-- address or hash, nor delete it. Retention, when it comes, grants what it needs (docs/adr/0035).
DO $$
DECLARE
  app_role text := regexp_replace(current_user, '_migrator$', '_app');
BEGIN
  IF app_role = current_user THEN
    RAISE EXCEPTION 'Migrations must run as the service''s migrator role, not %', current_user;
  END IF;
  EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON invitations FROM %I', app_role);
  EXECUTE format(
    'GRANT UPDATE (accepted_at, accepted_by, revoked_at, revoked_by) ON invitations TO %I',
    app_role
  );
END
$$;

-- An accepted or withdrawn invitation is final, for every role: the column grants above still allow
-- the app role to set those columns, so this refuses any change to an invitation once used.
CREATE FUNCTION invitations_refuse_reopening() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.accepted_at IS NOT NULL OR OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'an invitation is used once (% refused)', TG_OP
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER invitations_used_once
  BEFORE UPDATE ON invitations
  FOR EACH ROW EXECUTE FUNCTION invitations_refuse_reopening();
