-- Whether the subject is a member of the tenant (docs/adr/0057): every member may read the roles and
-- who holds them, without a role. `member_version` is the version of the tenancy service's event that
-- said so; `version` beside it may belong to a removal that is only reserved (docs/adr/0031).
-- Members of before are made known by tenancy.member.confirmed.v1; until then nothing changes for them.
ALTER TABLE membership_versions
  ADD COLUMN member boolean NOT NULL DEFAULT false,
  ADD COLUMN member_version bigint NOT NULL DEFAULT 0 CHECK (member_version >= 0);
