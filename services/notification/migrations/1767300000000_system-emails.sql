-- The platform's own emails to one person (docs/adr/0048).

-- system_emails: one row per email. Most are queued here and sent by the dispatcher. An email whose
-- link is a secret (an invitation) is sent at once instead: its row keeps the state only, never the
-- address or the link, so `address` is empty and the dispatcher never takes it.
CREATE TABLE system_emails (
  id uuid PRIMARY KEY,
  -- The tenant it is about; empty for a notice about the reader's own account.
  tenant_id uuid,
  kind text NOT NULL CHECK (kind ~ '^[a-z][a-z0-9-]{0,62}$'),
  locale text NOT NULL CHECK (locale IN ('en', 'de')),
  address text CHECK (char_length(address) BETWEEN 3 AND 254 AND address ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  -- The facts the text needs (src/domain/system-email.ts): never a secret.
  params jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(params) = 'object' AND octet_length(params::text) <= 4096),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 100),
  next_attempt_at timestamptz NOT NULL,
  last_error text CHECK (char_length(last_error) <= 500),
  failure text CHECK (failure IN ('permanent', 'exhausted')),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  CHECK ((status = 'sent') = (sent_at IS NOT NULL)),
  CHECK ((status = 'failed') = (failure IS NOT NULL)),
  -- A sent email's address has no further use.
  CHECK (status <> 'sent' OR address IS NULL)
);

-- The dispatcher's query: due emails, oldest first.
CREATE INDEX system_emails_due_idx ON system_emails (next_attempt_at, id)
  WHERE status = 'queued' AND address IS NOT NULL;

ALTER TABLE system_emails SET (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.05);

-- No tenant ever reads this table: it is reached only in a transaction that sets app.system_emails
-- to 'on' and no tenant (withSettingsTransaction). The setting is trusted like app.tenant_id: only
-- the service's own code sets it, with parameters.
ALTER TABLE system_emails ENABLE ROW LEVEL SECURITY;
ALTER TABLE system_emails FORCE ROW LEVEL SECURITY;
CREATE POLICY system_emails_service_only ON system_emails
  USING (
    current_setting('app.system_emails', true) = 'on'
    AND COALESCE(current_setting('app.tenant_id', true), '') = ''
  )
  WITH CHECK (
    current_setting('app.system_emails', true) = 'on'
    AND COALESCE(current_setting('app.tenant_id', true), '') = ''
  );
