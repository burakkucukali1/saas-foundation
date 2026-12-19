-- The deletes of a subject's pending emails (an unsubscribe, a member's removal) find them by this
-- index, not by scanning every delivery of the tenant: sent ones are kept (docs/adr/0021).
CREATE INDEX email_deliveries_pending_subject_idx ON email_deliveries (tenant_id, subject)
  WHERE status = 'pending';
