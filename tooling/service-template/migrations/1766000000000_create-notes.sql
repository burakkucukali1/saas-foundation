-- Notes of the __name__ service. Owned by the migrator; the app role gets DML through default privileges.
-- Tenant data (docs/adr/0010): tenant_id leads the primary key and the list index, and row-level
-- security is ENABLED and FORCED, so even a query without a tenant filter sees only the tenant of
-- its transaction (withTenantTransaction), and a transaction without a tenant sees nothing.
CREATE TABLE notes (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  body text NOT NULL DEFAULT '' CHECK (char_length(body) <= 10000),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, id)
);

CREATE INDEX notes_tenant_created_at_idx ON notes (tenant_id, created_at DESC, id DESC);

ALTER TABLE notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE notes FORCE ROW LEVEL SECURITY;

CREATE POLICY notes_tenant_isolation ON notes
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
