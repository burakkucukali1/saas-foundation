-- Tenant provisioning as a saga (docs/adr/0015). The provisioning CLI is the orchestrator; its state
-- lives here, so a run that stops half-way can be resumed or compensated.
--
-- tenants.status: a tenant is served only when it is active. Tenants that existed before
-- provisioning are active.
ALTER TABLE tenants
  ADD COLUMN status text NOT NULL DEFAULT 'active'
  CHECK (status IN ('provisioning', 'active', 'failed'));

-- One saga per tenant: who becomes the owner, which steps are done, and how the last run ended.
-- The tenant's slug, name and placement are on the tenant itself.
CREATE TABLE provisioning_sagas (
  tenant_id uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
  owner_subject text NOT NULL CHECK (char_length(owner_subject) BETWEEN 1 AND 255),
  completed_steps text[] NOT NULL DEFAULT '{}'
    CHECK (completed_steps <@ ARRAY['register', 'databases', 'owner', 'activate']),
  -- compensating: an undo started; a later run finishes it and never goes forward from it.
  state text NOT NULL CHECK (state IN ('running', 'compensating', 'completed', 'failed')),
  attempts integer NOT NULL DEFAULT 1 CHECK (attempts > 0),
  -- The error that made the last run fail: its name and message, never a connection string.
  last_error text CHECK (char_length(last_error) <= 1000),
  started_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

ALTER TABLE provisioning_sagas ENABLE ROW LEVEL SECURITY;
ALTER TABLE provisioning_sagas FORCE ROW LEVEL SECURITY;

CREATE POLICY provisioning_sagas_tenant_isolation ON provisioning_sagas
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- The version of each membership event (tenancy.member.added.v1, tenancy.member.removed.v1): the
-- access service applies an event only if its version is higher than the last one it applied for
-- that subject and tenant, so events that arrive out of order cannot undo a later change.
CREATE SEQUENCE membership_event_versions;

-- The provisioner looks a tenant up by slug before it knows the tenant's id: in a transaction that
-- sets app.provisioning to 'on', it may read (only read) every tenant. That setting is trusted like
-- app.tenant_id and app.outbox_relay: only the service's own code sets it, with parameters.
CREATE POLICY tenants_provisioning_lookup ON tenants FOR SELECT
  USING (current_setting('app.provisioning', true) = 'on');
