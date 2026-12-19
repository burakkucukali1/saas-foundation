-- Membership versions and tighter rules for the email tables (docs/adr/0021).

-- memberships: the latest membership change of the tenancy service applied per subject and tenant
-- (docs/adr/0015). Its events carry a version; an event older than the one recorded here changes
-- nothing. A removal stays as a row with present = false: the tombstone that refuses a subscription
-- of a subject who left. Version 0 is a subscriber whose member.added has not arrived yet; every
-- event's version is higher.
CREATE TABLE memberships (
  tenant_id uuid NOT NULL,
  subject text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 255),
  version bigint NOT NULL CHECK (version >= 0),
  present boolean NOT NULL,
  PRIMARY KEY (tenant_id, subject)
);

ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY memberships_tenant_isolation ON memberships
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- The membership version a subscription was made under: a member.removed of a higher version
-- removes it, a late one of a lower version does not.
ALTER TABLE email_subscriptions
  ADD COLUMN member_version bigint NOT NULL DEFAULT 0 CHECK (member_version >= 0);

-- A queued email's address has the subscription's shape too.
ALTER TABLE email_deliveries
  ADD CONSTRAINT email_deliveries_address_shape CHECK (address ~ '^[^@[:space:]]+@[^@[:space:]]+$');

-- Deliveries change several times each (attempts, then sent or failed): clean up dead rows early.
ALTER TABLE email_deliveries SET (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.05);

-- The dispatcher's cross-tenant read only outside a tenant transaction: one transaction is either a
-- tenant's or the dispatcher's.
DROP POLICY email_deliveries_dispatcher_select ON email_deliveries;
CREATE POLICY email_deliveries_dispatcher_select ON email_deliveries FOR SELECT
  USING (
    current_setting('app.email_dispatcher', true) = 'on'
    AND COALESCE(current_setting('app.tenant_id', true), '') = ''
  );
