-- Where each tenant's data lives, as this service learns it from the tenancy service's
-- `tenancy.tenant.provisioned.v1` events (docs/adr/0015, @workspace/tenancy). A tenant without a row
-- is not served. The table exists in every silo database too, as the same migrations run there; only
-- the service's own database's copy is used.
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
