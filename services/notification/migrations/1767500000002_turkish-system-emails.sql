-- As the two migrations before it, for the system emails.
ALTER TABLE system_emails
  DROP CONSTRAINT system_emails_locale_check,
  ADD CONSTRAINT system_emails_locale_check CHECK (locale IN ('en', 'de', 'tr')) NOT VALID;
