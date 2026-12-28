-- A member's removal, reserved here before the tenancy service deletes the membership
-- (docs/adr/0031). `removing` is set by the reservation, which succeeds only while the subject
-- holds no assignment, and is cleared by the next membership event. While it is set, no assignment
-- is given to the subject, so `member.removed` never takes away a role (the last owner's included)
-- that was given after the check. The row lock of the subject's row serializes the two.
--
-- A reservation or an assignment may come before any membership event of the subject: its row is
-- then created with version 0, which every event's version (1 or more) supersedes.
ALTER TABLE membership_versions ADD COLUMN removing boolean NOT NULL DEFAULT false;
ALTER TABLE membership_versions DROP CONSTRAINT membership_versions_version_check;
ALTER TABLE membership_versions ADD CONSTRAINT membership_versions_version_check CHECK (version >= 0);
