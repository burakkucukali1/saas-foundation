-- The version of the last subscription change of each tenant that billing reported
-- (billing.subscription.changed.v1, docs/adr/0037), applied only forwards: a late event changes
-- nothing. Tenant data (docs/adr/0010): row-level security ENABLED and FORCED, as every table here.
CREATE TABLE subscription_versions (
  tenant_id uuid PRIMARY KEY,
  version bigint NOT NULL CHECK (version BETWEEN 1 AND 9007199254740991)
);

ALTER TABLE subscription_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_versions FORCE ROW LEVEL SECURITY;

CREATE POLICY subscription_versions_tenant_isolation ON subscription_versions
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
