-- Checks the rows of before; reads and writes go on meanwhile.
ALTER TABLE email_deliveries VALIDATE CONSTRAINT email_deliveries_failure_known;
