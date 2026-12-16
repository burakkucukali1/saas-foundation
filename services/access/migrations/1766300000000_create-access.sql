-- Roles and assignments of the access service (docs/adr/0013). Owned by the migrator; the app role
-- gets DML through default privileges. Tenant data (docs/adr/0010): tenant_id leads every key, and
-- row-level security is ENABLED and FORCED, so a transaction sees only the tenant it set
-- (withTenantTransaction) and a transaction without a tenant sees nothing.
--
-- The permission catalog and the system roles are code (@workspace/contracts), not rows: a role
-- names permissions as text, and one the catalog no longer has grants nothing and is flagged.
CREATE TABLE roles (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  name text NOT NULL CHECK (name ~ '^[a-z][a-z0-9-]{0,62}$'),
  -- One dimension, 1 to 200 keys, none NULL or empty.
  permissions text[] NOT NULL CHECK (
    array_ndims(permissions) = 1
    AND cardinality(permissions) BETWEEN 1 AND 200
    AND array_position(permissions, NULL) IS NULL
    AND array_position(permissions, '') IS NULL
  ),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, id),
  -- Named: the store maps a violation of exactly this constraint to a conflict.
  CONSTRAINT roles_name_unique UNIQUE (tenant_id, name)
);

-- An assignment gives a subject one role in one tenant, for the whole tenant (no scope) or for one
-- resource. A tenant role is referenced with the assignment's own tenant_id, so an assignment can
-- never name another tenant's role, and deleting a role deletes its assignments.
CREATE TABLE assignments (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  -- Keycloak's user id (the token's sub claim).
  subject text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 255),
  system_role text CHECK (system_role ~ '^[a-z][a-z0-9-]{0,62}$'),
  role_id uuid,
  scope_type text CHECK (scope_type ~ '^[a-z][a-z0-9-]{0,62}$'),
  scope_id text CHECK (scope_id ~ '^[A-Za-z0-9._:-]{1,200}$'),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, role_id) REFERENCES roles (tenant_id, id) ON DELETE CASCADE,
  -- Exactly one kind of role, and a scope is a type and an id or neither.
  CHECK ((system_role IS NULL) <> (role_id IS NULL)),
  CHECK ((scope_type IS NULL) = (scope_id IS NULL)),
  -- The same role for the same scope once per subject (NULLs count as equal: PostgreSQL 15+).
  CONSTRAINT assignments_unique UNIQUE NULLS NOT DISTINCT
    (tenant_id, subject, system_role, role_id, scope_type, scope_id)
);

-- The decision's query: the grants of one subject in one tenant. The unique constraint's index,
-- led by (tenant_id, subject), serves it, and the list by subject too. Deleting a role scans its
-- assignments through the foreign key; this index keeps that cheap.
CREATE INDEX assignments_role_idx ON assignments (tenant_id, role_id) WHERE role_id IS NOT NULL;

-- The tenant-wide owners, locked before an owner is removed.
CREATE INDEX assignments_tenant_owners_idx ON assignments (tenant_id)
  WHERE system_role = 'owner' AND scope_type IS NULL;

-- The tenant's list, oldest first.
CREATE INDEX assignments_tenant_created_at_idx ON assignments (tenant_id, created_at, id);

ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE roles FORCE ROW LEVEL SECURITY;
ALTER TABLE assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE assignments FORCE ROW LEVEL SECURITY;

CREATE POLICY roles_tenant_isolation ON roles
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY assignments_tenant_isolation ON assignments
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
