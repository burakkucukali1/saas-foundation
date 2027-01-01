-- Turkish as a language of the emails (docs/adr/0056). The checks only get wider, so no row of
-- before can break them. NOT VALID: the last of these migrations checks the rows, so this one holds
-- its exclusive lock for a moment only. One table per migration: waiting for one table (an email
-- being sent holds its row) must not keep another one locked.
ALTER TABLE email_subscriptions
  DROP CONSTRAINT email_subscriptions_locale_check,
  ADD CONSTRAINT email_subscriptions_locale_check CHECK (locale IN ('en', 'de', 'tr')) NOT VALID;
