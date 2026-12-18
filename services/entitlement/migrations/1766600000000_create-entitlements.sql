-- Entitlement data (docs/adr/0019). Owned by the migrator; the app role gets DML through default
-- privileges. Plans, features and meters are defined in code (src/domain/catalog.ts); these tables
-- hold only what each tenant has of them. Tenant data (docs/adr/0010): tenant_id leads every primary
-- key, and row-level security is ENABLED and FORCED on every table, so even a query without a tenant
-- filter sees only the tenant of its transaction, and a transaction without a tenant sees nothing.

-- One row per tenant the service has heard of. Its lock serializes the tenant's plan changes and
-- membership events; usage recordings take it shared. No plan key: the catalog's default plan.
CREATE TABLE tenant_entitlements (
  tenant_id uuid PRIMARY KEY,
  plan_key text CHECK (plan_key ~ '^[a-z][a-z0-9-]{0,62}$'),
  plan_assigned_at timestamptz,
  -- The members gauge: changed by one for each membership event that changes a subject's state.
  members integer NOT NULL DEFAULT 0 CHECK (members >= 0),
  CHECK ((plan_key IS NULL) = (plan_assigned_at IS NULL))
);

-- The version of each subject's last membership change (tenancy events v1), applied only forwards,
-- and whether the subject is a member after it. Kept after removal, so a late "added" changes nothing.
CREATE TABLE memberships (
  tenant_id uuid NOT NULL,
  subject text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 255),
  version bigint NOT NULL CHECK (version > 0),
  member boolean NOT NULL,
  PRIMARY KEY (tenant_id, subject)
);

-- Usage of a monthly meter in one calendar month (UTC), named by its first day. The key leads with
-- the period, which is how the service reads it (all meters of one month). Usage stays within
-- JavaScript's safe integers, which the service reads it as.
CREATE TABLE usage_counters (
  tenant_id uuid NOT NULL,
  period_start date NOT NULL CHECK (EXTRACT(DAY FROM period_start) = 1),
  meter text NOT NULL CHECK (meter ~ '^[a-z][a-z0-9-]{0,62}$'),
  used bigint NOT NULL CHECK (used BETWEEN 0 AND 9007199254740991),
  PRIMARY KEY (tenant_id, period_start, meter)
);

ALTER TABLE tenant_entitlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_entitlements FORCE ROW LEVEL SECURITY;
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
ALTER TABLE usage_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_entitlements_tenant_isolation ON tenant_entitlements
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY memberships_tenant_isolation ON memberships
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY usage_counters_tenant_isolation ON usage_counters
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
