-- Tells the access service which members there are (docs/adr/0057): it keeps memberships from now on,
-- and events of before this migration are gone. One `tenancy.member.confirmed.v1` per membership. The
-- membership takes the event's version too, so a removal under way, reserved at an older one, no
-- longer finds it (docs/adr/0031) and is asked for again.
--
-- Before it: replace every instance of the access service. An event no queue is bound to is lost, and
-- an instance that does not know it sends it to the dead letters.
--
-- NO FORCE: the owner of the tables sees every tenant's rows in this transaction only (docs/adr/0011).
-- Until it ends, nothing else reads the two tables: for a large number of members, see docs/adr/0057.
ALTER TABLE memberships NO FORCE ROW LEVEL SECURITY;
ALTER TABLE outbox NO FORCE ROW LEVEL SECURITY;

WITH confirmed AS (
  UPDATE memberships
     SET version = nextval('membership_event_versions')
  RETURNING tenant_id, subject, version
)
INSERT INTO outbox (tenant_id, id, type, payload, correlation_id, occurred_at)
SELECT tenant_id,
       gen_random_uuid(),
       'tenancy.member.confirmed.v1',
       jsonb_build_object('subject', subject, 'version', version),
       'migration-confirm-members',
       now()
  FROM confirmed;

ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
ALTER TABLE outbox FORCE ROW LEVEL SECURITY;
