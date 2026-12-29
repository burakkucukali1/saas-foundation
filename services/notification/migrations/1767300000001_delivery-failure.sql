-- Why a notification's email was given up (docs/adr/0048); empty for one given up before this column
-- existed. NOT VALID: the table keeps every delivery, and checking them all here would hold the
-- exclusive lock meanwhile. The next migration, a transaction of its own, checks them.
ALTER TABLE email_deliveries ADD COLUMN IF NOT EXISTS failure text;
ALTER TABLE email_deliveries
  ADD CONSTRAINT email_deliveries_failure_known
  CHECK (failure IN ('permanent', 'exhausted')) NOT VALID;
