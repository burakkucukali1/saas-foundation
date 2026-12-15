-- The tenant registry and memberships (docs/adr/0010). Owned by the migrator; the app role gets DML
-- through default privileges. Both tables are under row-level security, ENABLED and FORCED:
-- - with the transaction's tenant (app.tenant_id), a tenant and its memberships can be read and
--   written, as provisioning does;
-- - with the transaction's subject (app.subject, the user id from the access token), the user's own
--   memberships and the tenants they belong to can be read, and nothing else;
-- - without either, nothing.
CREATE TABLE tenants (
  id uuid PRIMARY KEY,
  -- The tenant's name in URLs (docs/adr/0004): 3 to 63 lowercase letters, digits and inner hyphens.
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  -- Where the tenant's data lives: shared databases (pool) or its own (silo). Recorded only; routing
  -- to silo databases comes with provisioning.
  placement text NOT NULL DEFAULT 'pool' CHECK (placement IN ('pool', 'silo')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memberships (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  -- Keycloak's user id (the token's sub claim).
  subject text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, subject)
);

-- The tenants of one user.
CREATE INDEX memberships_subject_idx ON memberships (subject, tenant_id);

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;

-- Permissive policies combine with OR per command: reads see the tenant's rows or the subject's,
-- writes only the tenant's.
CREATE POLICY tenants_tenant_isolation ON tenants
  USING (id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY tenants_of_subject ON tenants FOR SELECT
  USING (EXISTS (
    SELECT FROM memberships m
     WHERE m.tenant_id = tenants.id
       AND m.subject = NULLIF(current_setting('app.subject', true), '')
  ));

CREATE POLICY memberships_tenant_isolation ON memberships
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY memberships_of_subject ON memberships FOR SELECT
  USING (subject = NULLIF(current_setting('app.subject', true), ''));
