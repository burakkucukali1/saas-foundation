-- As the migration before it, for the notification emails.
ALTER TABLE email_deliveries
  DROP CONSTRAINT email_deliveries_locale_check,
  ADD CONSTRAINT email_deliveries_locale_check CHECK (locale IN ('en', 'de', 'tr')) NOT VALID;
