// Making a membership, in the caller's tenant transaction: the row and its `member.added` event
// (docs/adr/0012, 0024). Accepting an invitation is the only way a member joins after provisioning
// (docs/adr/0035).
import type pg from 'pg';
import { enqueueMemberAdded, nextMembershipVersion } from './membership-events.ts';

export interface NewMembership {
  readonly tenantId: string;
  readonly subject: string;
  readonly at: Date;
  readonly correlationId: string;
}

/**
 * Inserts the membership and writes `tenancy.member.added.v1` (without a system role: roles are
 * given through the access service, under its rules); false when the subject is a member already.
 */
export async function insertMembership(
  client: pg.PoolClient,
  membership: NewMembership,
): Promise<boolean> {
  // The membership keeps the version of its `member.added`, so that a removal reserved before it
  // was made cannot delete it (docs/adr/0031).
  const version = await nextMembershipVersion(client);
  const inserted = await client.query(
    `INSERT INTO memberships (tenant_id, subject, created_at, version) VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant_id, subject) DO NOTHING`,
    [membership.tenantId, membership.subject, membership.at, version],
  );
  if (inserted.rowCount !== 1) return false;
  await enqueueMemberAdded(
    client,
    {
      tenantId: membership.tenantId,
      subject: membership.subject,
      correlationId: membership.correlationId,
      at: membership.at,
    },
    undefined,
    version,
  );
  return true;
}
