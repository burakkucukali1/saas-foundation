-- Checks the rows of before; reads and writes go on meanwhile.
ALTER TABLE email_subscriptions VALIDATE CONSTRAINT email_subscriptions_locale_check;
ALTER TABLE email_deliveries VALIDATE CONSTRAINT email_deliveries_locale_check;
ALTER TABLE system_emails VALIDATE CONSTRAINT system_emails_locale_check;
