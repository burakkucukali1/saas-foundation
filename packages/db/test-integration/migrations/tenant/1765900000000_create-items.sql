-- A tenant-scoped table as docs/adr/0010 prescribes (checked by db.test.ts): tenant_id leads the
-- primary key, row-level security is ENABLED and FORCED, and the policy reads the transaction's
-- tenant, so a missing tenant matches no rows.
CREATE TABLE items (
  tenant_id uuid NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY,
  label text NOT NULL,
  PRIMARY KEY (tenant_id, id)
);

ALTER TABLE items ENABLE ROW LEVEL SECURITY;
ALTER TABLE items FORCE ROW LEVEL SECURITY;

CREATE POLICY items_tenant_isolation ON items
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
