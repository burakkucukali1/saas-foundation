-- The membership event version of the `member.added` that made each membership (docs/adr/0031). A
-- removal is reserved in the access service at a version taken before it deletes the membership;
-- it deletes only a membership older than that version, so a member removed and added again
-- meanwhile is not removed by the older request (whose event access would ignore as stale).
-- Memberships made before this column, and the owner's made by provisioning, have version 0, which
-- is older than any reservation.
ALTER TABLE memberships ADD COLUMN version bigint NOT NULL DEFAULT 0 CHECK (version >= 0);
