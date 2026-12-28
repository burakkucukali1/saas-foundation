-- Transactional outbox and inbox of @workspace/messaging (docs/adr/0012). Keep this file as it is in
-- every service: the package's queries rely on these tables, and its tests run this same file.
--
-- outbox: events written in the transaction of the change they report; the relay publishes and
-- deletes them. A tenant transaction may only add rows of its own tenant and cannot read them back.
-- The relay reads and deletes rows of all tenants, but only in a transaction that sets
-- app.outbox_relay to 'on' (withSettingsTransaction). That setting is trusted like app.tenant_id:
-- only the service's own code sets it, with parameters. A row the relay can never publish (malformed,
-- or a type of another service) is parked: parked_at is set and the row stays for inspection.
CREATE TABLE outbox (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  type text NOT NULL CHECK (type ~ '^[a-z][a-z0-9]{1,29}(\.[a-z][a-z0-9-]{0,62}){2,}\.v[1-9][0-9]{0,5}$'),
  -- enqueueEvent allows 64 KiB of JSON text; jsonb's text form adds spaces, hence the margin.
  payload jsonb NOT NULL CHECK (octet_length(payload::text) <= 131072),
  correlation_id text NOT NULL CHECK (correlation_id ~ '^[A-Za-z0-9._:-]{1,128}$'),
  trace_context jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(trace_context) = 'object'),
  occurred_at timestamptz NOT NULL,
  parked_at timestamptz,
  PRIMARY KEY (tenant_id, id)
);

-- The relay's query: oldest rows that are not parked.
CREATE INDEX outbox_pending_idx ON outbox (occurred_at, tenant_id, id) WHERE parked_at IS NULL;

-- A queue table: rows are deleted all the time, so vacuum it after a fixed number of dead rows
-- rather than a share of the table, or dead index entries slow every poll.
ALTER TABLE outbox SET (autovacuum_vacuum_scale_factor = 0, autovacuum_vacuum_threshold = 1000);

ALTER TABLE outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbox FORCE ROW LEVEL SECURITY;

CREATE POLICY outbox_tenant_insert ON outbox FOR INSERT
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY outbox_relay_select ON outbox FOR SELECT
  USING (current_setting('app.outbox_relay', true) = 'on');
-- SELECT ... FOR UPDATE checks UPDATE policies too; the relay also parks rows (parked_at).
CREATE POLICY outbox_relay_update ON outbox FOR UPDATE
  USING (current_setting('app.outbox_relay', true) = 'on')
  WITH CHECK (current_setting('app.outbox_relay', true) = 'on');
CREATE POLICY outbox_relay_delete ON outbox FOR DELETE
  USING (current_setting('app.outbox_relay', true) = 'on');

-- inbox: ids of the events each consumer has handled, written in the transaction of the handler, so
-- an event delivered twice is handled once. Tenant data like any other. Rows are kept; a retention
-- job is deferred (docs/adr/0012): it will need an index on processed_at and a way across tenants.
CREATE TABLE inbox (
  tenant_id uuid NOT NULL,
  consumer text NOT NULL CHECK (char_length(consumer) BETWEEN 1 AND 100),
  message_id uuid NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, consumer, message_id)
);

ALTER TABLE inbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE inbox FORCE ROW LEVEL SECURITY;

CREATE POLICY inbox_tenant_isolation ON inbox
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
