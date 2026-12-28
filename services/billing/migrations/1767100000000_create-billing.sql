-- Billing data (docs/adr/0037). Owned by the migrator; the app role gets DML through default
-- privileges. Plans are defined in code (src/domain/billing.ts); these tables hold what each tenant
-- has at its payment provider. Never card data: payment happens on the provider's hosted pages.
-- Tenant data (docs/adr/0010): tenant_id leads every primary key, and row-level security is ENABLED
-- and FORCED on every table, so a transaction sees only its own tenant's rows and one without a
-- tenant sees nothing. Billing data is control-plane data: one database for every tenant, pool or
-- silo, like entitlement's.

-- The tenant's objects at the provider by their ids there. Today only its customer, which every
-- webhook names; a provider whose webhooks name something else adds a kind (docs/adr/0037).
-- An id belongs to one tenant only, so a webhook that names it leads to exactly one tenant.
CREATE TABLE provider_refs (
  tenant_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9-]{0,29}$'),
  kind text NOT NULL CHECK (kind IN ('customer')),
  external_id text NOT NULL CHECK (char_length(external_id) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, provider, kind, external_id)
);

-- The one index not led by tenant_id, on purpose: a webhook finds the tenant by the provider's id,
-- and an id may belong to one tenant only.
CREATE UNIQUE INDEX provider_refs_external_idx ON provider_refs (provider, kind, external_id);

-- One customer per tenant and provider.
CREATE UNIQUE INDEX provider_refs_one_customer_idx ON provider_refs (tenant_id, provider)
  WHERE kind = 'customer';

-- The tenant's current subscription as last read from the provider. version counts up with each
-- change and goes out with billing.subscription.changed.v1, so consumers apply only newer ones.
CREATE TABLE subscriptions (
  tenant_id uuid PRIMARY KEY,
  provider text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9-]{0,29}$'),
  external_id text NOT NULL CHECK (char_length(external_id) BETWEEN 1 AND 255),
  plan text CHECK (plan ~ '^[a-z][a-z0-9-]{0,62}$'),
  status text NOT NULL CHECK (status IN ('active', 'past-due', 'ended')),
  cancel_at_period_end boolean NOT NULL,
  current_period_end timestamptz,
  version bigint NOT NULL CHECK (version BETWEEN 1 AND 9007199254740991),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Invoices as the provider reported them; the provider's portal shows the documents.
CREATE TABLE invoices (
  tenant_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9-]{0,29}$'),
  external_id text NOT NULL CHECK (char_length(external_id) BETWEEN 1 AND 255),
  amount bigint NOT NULL CHECK (amount BETWEEN 0 AND 9007199254740991),
  currency text NOT NULL CHECK (currency ~ '^[a-z]{3}$'),
  status text NOT NULL CHECK (status IN ('draft', 'open', 'paid', 'uncollectible', 'void')),
  issued_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, provider, external_id)
);

-- The list query: a tenant's invoices, newest first.
CREATE INDEX invoices_tenant_issued_at_idx ON invoices (tenant_id, issued_at DESC, external_id);

ALTER TABLE provider_refs ENABLE ROW LEVEL SECURITY;
ALTER TABLE provider_refs FORCE ROW LEVEL SECURITY;
ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions FORCE ROW LEVEL SECURITY;
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices FORCE ROW LEVEL SECURITY;

CREATE POLICY provider_refs_tenant_isolation ON provider_refs
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- A webhook names the provider's customer, not a tenant: the webhook handler finds the tenant of a
-- customer, but only in a transaction that sets app.webhook_resolver to 'on'
-- (withSettingsTransaction), and it may only read there; everything else happens in that tenant's
-- own transaction. The setting is trusted like app.tenant_id: only the service's own code sets it,
-- with parameters (as app.outbox_relay). Never inside a tenant's transaction: there it would show
-- every tenant's customers.
CREATE POLICY provider_refs_webhook_resolver_select ON provider_refs FOR SELECT
  USING (
    current_setting('app.webhook_resolver', true) = 'on'
    AND NULLIF(current_setting('app.tenant_id', true), '') IS NULL
    AND kind = 'customer'
  );

CREATE POLICY subscriptions_tenant_isolation ON subscriptions
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY invoices_tenant_isolation ON invoices
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
