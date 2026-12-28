-- Self-service tenants (docs/adr/0039): a signed-in user who belongs to no tenant makes one for
-- themselves, through the provisioning saga, and becomes its owner.
--
-- How the tenant came to be. Every saga before this one was an operator's. The provisioned event
-- carries it, so the entitlement service can start a self-service tenant on its own plan.
ALTER TABLE provisioning_sagas
  ADD COLUMN origin text NOT NULL DEFAULT 'operator'
  CHECK (origin IN ('operator', 'self-service'));

-- A user may make a tenant only while they own no saga that is still running: the lookup is by
-- owner, across tenants.
CREATE INDEX provisioning_sagas_owner_idx ON provisioning_sagas (owner_subject, state);

-- With the transaction's subject (app.subject, the user id from the access token), the user's own
-- sagas, read only. That setting is trusted like app.tenant_id: only the service's own code sets
-- it, from a verified token, with parameters. The tenants of those sagas are read under
-- app.provisioning (tenants_provisioning_lookup), since a saga that has not reached its owner step
-- has no membership yet.
CREATE POLICY provisioning_sagas_of_owner ON provisioning_sagas FOR SELECT
  USING (owner_subject = NULLIF(current_setting('app.subject', true), ''));
