-- Records are read by when their events happened, newest first, ties broken by event_id, no longer by
-- when they were recorded (docs/adr/0063).

-- First, because it only keeps writers out: readers go on while it is built.
CREATE INDEX audit_records_occurred_idx ON audit_records (tenant_id, occurred_at DESC, event_id DESC);

-- The cursor carries milliseconds, so the stored times must have no more, or a page would skip or
-- repeat a record. The service has only ever written JavaScript dates, which have none.
ALTER TABLE audit_records
  ADD CONSTRAINT audit_records_occurred_ms CHECK (occurred_at = date_trunc('milliseconds', occurred_at));

-- Nothing reads in this order any more. An instance of the version before still does until it is
-- replaced: it then sorts the tenant's records instead.
DROP INDEX audit_records_recorded_idx;
