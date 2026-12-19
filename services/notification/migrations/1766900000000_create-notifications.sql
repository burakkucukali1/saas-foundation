-- Notifications, email subscriptions and email deliveries (docs/adr/0021). Control-plane data: one
-- database for every tenant, pool or silo. Every table is tenant data under row-level security.

-- notifications: what the tenant's members are told, one per event (the event's id). Written by the
-- event consumer only; never changed.
CREATE TABLE notifications (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  kind text NOT NULL CHECK (kind ~ '^[a-z][a-z0-9-]{0,62}$'),
  -- The facts the text needs (src/domain/notification.ts), a small JSON object.
  params jsonb NOT NULL CHECK (jsonb_typeof(params) = 'object' AND octet_length(params::text) <= 4096),
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

-- The page's query: the tenant's newest first.
CREATE INDEX notifications_recent_idx ON notifications (tenant_id, occurred_at DESC, id DESC);

-- email_subscriptions: members who want the tenant's notifications by email, at the verified address
-- of their access token when they subscribed. tenant_name is how their emails name the tenant.
CREATE TABLE email_subscriptions (
  tenant_id uuid NOT NULL,
  subject text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 255),
  address text NOT NULL CHECK (char_length(address) BETWEEN 3 AND 254 AND address ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  locale text NOT NULL CHECK (locale IN ('en', 'de')),
  tenant_name text NOT NULL CHECK (char_length(tenant_name) BETWEEN 1 AND 200),
  subscribed_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, subject)
);

-- email_deliveries: one email of a notification to one subscriber, and what became of it. The
-- address, language and tenant name are copied from the subscription when the email is queued.
CREATE TABLE email_deliveries (
  tenant_id uuid NOT NULL,
  notification_id uuid NOT NULL,
  subject text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 255),
  address text NOT NULL CHECK (char_length(address) BETWEEN 3 AND 254),
  locale text NOT NULL CHECK (locale IN ('en', 'de')),
  tenant_name text NOT NULL CHECK (char_length(tenant_name) BETWEEN 1 AND 200),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 100),
  next_attempt_at timestamptz NOT NULL,
  last_error text CHECK (char_length(last_error) <= 500),
  sent_at timestamptz,
  PRIMARY KEY (tenant_id, notification_id, subject),
  FOREIGN KEY (tenant_id, notification_id) REFERENCES notifications (tenant_id, id),
  CHECK ((status = 'sent') = (sent_at IS NOT NULL))
);

-- The dispatcher's query: due emails of every tenant, oldest first.
CREATE INDEX email_deliveries_due_idx ON email_deliveries (next_attempt_at, tenant_id, notification_id, subject)
  WHERE status = 'pending';

ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY notifications_tenant_isolation ON notifications
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE email_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_subscriptions FORCE ROW LEVEL SECURITY;
CREATE POLICY email_subscriptions_tenant_isolation ON email_subscriptions
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE email_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_deliveries FORCE ROW LEVEL SECURITY;
CREATE POLICY email_deliveries_tenant_isolation ON email_deliveries
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
-- The dispatcher finds due emails of all tenants, but only in a transaction that sets
-- app.email_dispatcher to 'on' (withSettingsTransaction), and it may only read there: it sends and
-- updates each email in that email's own tenant transaction. The setting is trusted like
-- app.tenant_id: only the service's own code sets it, with parameters (as app.outbox_relay).
CREATE POLICY email_deliveries_dispatcher_select ON email_deliveries FOR SELECT
  USING (current_setting('app.email_dispatcher', true) = 'on');
