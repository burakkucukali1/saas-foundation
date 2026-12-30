-- Password reset emails (docs/adr/0050): Keycloak writes and sends them, so the row holds neither the
-- address nor the link. It keeps who asked, to limit how often one user may ask.
-- NOT VALID: the next migration, a transaction of its own, checks the rows of before.
ALTER TABLE system_emails ADD COLUMN IF NOT EXISTS subject text;
ALTER TABLE system_emails
  ADD CONSTRAINT system_emails_subject_length
  CHECK (char_length(subject) BETWEEN 1 AND 255) NOT VALID;
