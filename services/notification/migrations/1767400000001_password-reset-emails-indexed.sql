-- Checks the rows of before; reads and writes go on meanwhile.
ALTER TABLE system_emails VALIDATE CONSTRAINT system_emails_subject_length;

-- The limit's query: one user's emails of a kind, newest first. Only rows with a subject are in it, so
-- it is empty when it is made; making it blocks writes to this small table for a moment only.
CREATE INDEX IF NOT EXISTS system_emails_subject_idx ON system_emails (subject, kind, created_at DESC)
  WHERE subject IS NOT NULL;
