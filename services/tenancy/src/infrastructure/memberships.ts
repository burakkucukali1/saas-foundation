// Making a membership, in the caller's tenant transaction: the row and its `member.added` event
// (docs/adr/0012, 0024). Accepting an invitation is the only way a member joins after provisioning
// (docs/adr/0035).
import { invitedRole } from '@workspace/contracts';
import type pg from 'pg';
import type { InvitedRole } from '../domain/invitation.ts';
import { enqueueMemberAdded, nextMembershipVersion } from './membership-events.ts';

export interface NewMembership {
  readonly tenantId: string;
  readonly subject: string;
  readonly at: Date;
  readonly correlationId: string;
  /** The role the invitation offered, and who offered it (docs/adr/0052). */
  readonly grant?: { readonly role: InvitedRole; readonly grantedBy: string };
}

/**
 * Inserts the membership and writes `tenancy.member.added.v1`, with the role its invitation offered,
 * if any: the access service decides whether to give it. False when the subject is a member already;
 * then no event is written, so an invitation never changes the roles of a member.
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
  // A system role the contract no longer knows is not given: the user joins without one.
  const role = invitedRole.safeParse(membership.grant?.role);
  await enqueueMemberAdded(
    client,
    {
      tenantId: membership.tenantId,
      subject: membership.subject,
      correlationId: membership.correlationId,
      at: membership.at,
    },
    {
      version,
      ...(membership.grant !== undefined && role.success
        ? { grant: { role: role.data, grantedBy: membership.grant.grantedBy } }
        : {}),
    },
  );
  return true;
}
