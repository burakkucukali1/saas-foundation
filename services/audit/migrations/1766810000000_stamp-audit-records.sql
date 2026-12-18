-- The recording time is the database's, never the writer's (docs/adr/0020). The column default applied
-- only when an insert left the column out; this trigger sets it on every insert, for every role, so a
-- record cannot be backdated or dated ahead, and the time always has the millisecond precision the
-- read API's cursor carries. statement_timestamp(): the records of one statement share a time, and
-- the event id orders them.
CREATE FUNCTION audit_records_stamp() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  NEW.recorded_at := date_trunc('milliseconds', statement_timestamp());
  RETURN NEW;
END
$$;

CREATE TRIGGER audit_records_stamp
  BEFORE INSERT ON audit_records
  FOR EACH ROW EXECUTE FUNCTION audit_records_stamp();

-- Holds even if the trigger is gone: the cursor matches stored times exactly only at this precision.
ALTER TABLE audit_records
  ADD CONSTRAINT audit_records_recorded_ms CHECK (recorded_at = date_trunc('milliseconds', recorded_at));
