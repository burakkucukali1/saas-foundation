-- Audit records (docs/adr/0020): one row per event of the foundation's services that the audit
-- service consumed. Owned by the migrator; the app role gets DML through default privileges, of which
-- this migration takes UPDATE and DELETE back (TRUNCATE too, which they never grant): the table is
-- append-only for the app. Tenant data (docs/adr/0010):
-- tenant_id leads every key and index, and row-level security is ENABLED and FORCED.
CREATE TABLE audit_records (
  tenant_id uuid NOT NULL,
  -- The event's id (envelope): an event is recorded once, however often it is delivered.
  event_id uuid NOT NULL,
  -- `<publisher service>.<entity>.<fact>.v<n>`; the consumer checked that the publisher is the first
  -- segment (docs/adr/0012), so the source service is that segment.
  event_type text NOT NULL CHECK (event_type ~ '^[a-z][a-z0-9]{1,29}(\.[a-z][a-z0-9-]{0,62}){2,}\.v[1-9][0-9]{0,5}$'),
  -- The subject (user) the event is about, when it names one.
  subject text CHECK (char_length(subject) BETWEEN 1 AND 255),
  correlation_id text NOT NULL CHECK (correlation_id ~ '^[A-Za-z0-9._:-]{1,128}$'),
  -- When the publisher says it happened.
  occurred_at timestamptz NOT NULL,
  -- When it was recorded here, to the millisecond (what the service reads back, as JavaScript dates
  -- hold): newest first, ties broken by event_id, and the cursor of the read API. Set by a trigger on
  -- every insert (1766810000000_stamp-audit-records.sql).
  recorded_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', clock_timestamp()),
  -- The event's payload, as its contract version parsed it. Envelopes carry at most 64 KiB of JSON;
  -- jsonb's text form adds spaces, hence the margin (as in the outbox).
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 131072),
  PRIMARY KEY (tenant_id, event_id)
);

-- The read API's order: a tenant's newest records first.
CREATE INDEX audit_records_recorded_idx ON audit_records (tenant_id, recorded_at DESC, event_id DESC);

ALTER TABLE audit_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_records FORCE ROW LEVEL SECURITY;

CREATE POLICY audit_records_tenant_isolation ON audit_records
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Append-only, twice over. First the privileges: the app role (`<service>_app`, next to the
-- `<service>_migrator` running this) may only insert and read. Provisioning never re-grants on
-- existing tables (infra/postgres/init/10-service-databases.sh).
DO $$
DECLARE
  app_role text := regexp_replace(current_user, '_migrator$', '_app');
BEGIN
  IF app_role = current_user THEN
    RAISE EXCEPTION 'Migrations must run as the service''s migrator role, not %', current_user;
  END IF;
  EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON audit_records FROM %I', app_role);
END
$$;

-- Then triggers, which refuse the change to every role that runs it, the owner included. They guard
-- against mistakes and the app role, not against the owner: a migration (or the migrator role) could
-- drop or disable them, as a superuser could. The service checks both safeguards at start-up and in
-- its readiness (src/infrastructure/append-only.ts). Retention, when it comes, is a migration that
-- says so (docs/adr/0020).
CREATE FUNCTION audit_records_refuse_change() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit records are append-only (% refused)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;

CREATE TRIGGER audit_records_append_only
  BEFORE UPDATE OR DELETE ON audit_records
  FOR EACH ROW EXECUTE FUNCTION audit_records_refuse_change();

CREATE TRIGGER audit_records_no_truncate
  BEFORE TRUNCATE ON audit_records
  FOR EACH STATEMENT EXECUTE FUNCTION audit_records_refuse_change();
