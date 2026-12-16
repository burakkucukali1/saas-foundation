-- The latest membership change applied per subject and tenant (docs/adr/0015). The tenancy service's
-- membership events carry a version; an event older than the one recorded here changes nothing, so
-- a late `member.added` cannot give back a role that a later `member.removed` took away, nor the
-- other way round. Rows are kept after a removal: they are the tombstones that make this work.
CREATE TABLE membership_versions (
  tenant_id uuid NOT NULL,
  subject text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 255),
  version bigint NOT NULL CHECK (version > 0),
  PRIMARY KEY (tenant_id, subject)
);

ALTER TABLE membership_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE membership_versions FORCE ROW LEVEL SECURITY;

CREATE POLICY membership_versions_tenant_isolation ON membership_versions
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
