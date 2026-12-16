-- The placement read model as the service template creates it (tooling/service-template), plus a
-- tenant-scoped table, so the tests see where a tenant's rows land.
CREATE TABLE tenant_placements (
  tenant_id uuid PRIMARY KEY,
  placement text NOT NULL CHECK (placement IN ('pool', 'silo')),
  recorded_at timestamptz NOT NULL
);

ALTER TABLE tenant_placements ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_placements FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_placements_tenant_isolation ON tenant_placements
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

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
