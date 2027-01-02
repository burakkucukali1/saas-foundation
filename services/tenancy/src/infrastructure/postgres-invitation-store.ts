// A tenant's invitations (docs/adr/0035). Every query runs in the tenant's transaction (row-level
// security, docs/adr/0010), and each change writes its event to the outbox in the same transaction
// (docs/adr/0012). Creating and accepting first lock the tenant row, so the seats the members and
// the open invitations take are counted by one transaction at a time. SQL with parameters only.
import { randomUUID } from 'node:crypto';
import { invitedRole, TENANCY_EVENTS } from '@workspace/contracts';
import { withTenantTransaction } from '@workspace/db';
import type pg from 'pg';
import type { AcceptResult, CreateResult, InvitationStore } from '../application/invitations.ts';
import { INVITATION_BUDGET_WINDOW_MS, INVITATIONS_PER_DAY } from '../domain/invitation.ts';
import type { InvitedRole, PendingInvitation } from '../domain/invitation.ts';
import type { Placement, Tenant } from '../domain/tenant.ts';
import { enqueueInvitationEvent } from './invitation-events.ts';
import { insertMembership } from './memberships.ts';

interface InvitationRow {
  readonly id: string;
  readonly email: string;
  readonly invited_by: string;
  readonly created_at: Date;
  readonly expires_at: Date;
  readonly system_role: string | null;
  readonly role_id: string | null;
}

/** The role offered, if any; the table's check allows at most one kind. */
function roleOf(row: Pick<InvitationRow, 'system_role' | 'role_id'>): {
  readonly role?: InvitedRole;
} {
  if (row.system_role !== null) return { role: { kind: 'system', key: row.system_role } };
  if (row.role_id !== null) return { role: { kind: 'tenant', roleId: row.role_id } };
  return {};
}

interface TenantRow {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly placement: Placement;
  readonly created_at: Date;
  readonly status: string;
}

/** The tenant, locked for the rest of the transaction; undefined unless it exists and is active. */
async function lockActiveTenant(
  client: pg.PoolClient,
  tenantId: string,
): Promise<Tenant | undefined> {
  const { rows } = await client.query<TenantRow>(
    'SELECT id, slug, name, placement, created_at, status FROM tenants WHERE id = $1 FOR UPDATE',
    [tenantId],
  );
  const row = rows[0];
  if (row?.status !== 'active') return undefined;
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    placement: row.placement,
    createdAt: row.created_at,
  };
}

/** The open invitations of the tenant at `now`: neither accepted nor withdrawn, and not expired. */
const OPEN = 'accepted_at IS NULL AND revoked_at IS NULL AND expires_at > $2';

/** Withdraws the open invitation and writes its event; false when there is none. */
async function withdraw(
  client: pg.PoolClient,
  tenantId: string,
  id: string,
  by: string,
  reason: 'withdrawn' | 'not-sent',
  correlationId: string,
  at: Date,
): Promise<boolean> {
  const { rowCount } = await client.query(
    `UPDATE invitations SET revoked_at = $3, revoked_by = $4
      WHERE tenant_id = $1 AND id = $2 AND accepted_at IS NULL AND revoked_at IS NULL
        AND expires_at > $3`,
    [tenantId, id, at, by],
  );
  if (rowCount !== 1) return false;
  await enqueueInvitationEvent(
    client,
    { tenantId, correlationId, at },
    {
      type: TENANCY_EVENTS.invitationRevoked,
      payload: { invitationId: id, revokedBy: by, reason },
    },
  );
  return true;
}

/** Thrown inside create's transaction to roll it back, a withdrawal it made included. */
class NotCreated extends Error {
  readonly result: CreateResult;

  constructor(result: CreateResult) {
    super(result.status);
    this.result = result;
  }
}

/** `perDay`: how many invitations a tenant may make in the last 24 hours, withdrawn ones included. */
export function postgresInvitationStore(
  pool: pg.Pool,
  perDay: number = INVITATIONS_PER_DAY,
): InvitationStore {
  return {
    async list(tenantId, now) {
      const { rows } = await withTenantTransaction(pool, tenantId, (client) =>
        client.query<InvitationRow>(
          `SELECT id, email, invited_by, created_at, expires_at, system_role, role_id
             FROM invitations
            WHERE tenant_id = $1 AND ${OPEN} ORDER BY created_at DESC, id`,
          [tenantId, now],
        ),
      );
      return rows.map((row): PendingInvitation => ({
        id: row.id,
        email: row.email,
        invitedBy: row.invited_by,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        ...roleOf(row),
      }));
    },

    async create(tenantId, invitation, limit, correlationId, replaces): Promise<CreateResult> {
      return withTenantTransaction(pool, tenantId, async (client): Promise<CreateResult> => {
        const tenant = await lockActiveTenant(client, tenantId);
        if (tenant === undefined) return { status: 'inactive' };
        if (replaces !== undefined) {
          const { invitedBy, createdAt } = invitation;
          if (
            !(await withdraw(
              client,
              tenantId,
              replaces,
              invitedBy,
              'withdrawn',
              correlationId,
              createdAt,
            ))
          ) {
            return { status: 'gone' };
          }
        }
        const { rows } = await client.query<{ seats: number; invited: boolean; made: number }>(
          `SELECT ((SELECT count(*) FROM memberships WHERE tenant_id = $1)
                 + (SELECT count(*) FROM invitations WHERE tenant_id = $1 AND ${OPEN}))::int AS seats,
                  EXISTS (SELECT FROM invitations WHERE tenant_id = $1 AND ${OPEN} AND email = $3)
                    AS invited,
                  (SELECT count(*) FROM invitations WHERE tenant_id = $1 AND created_at > $4)::int
                    AS made`,
          [
            tenantId,
            invitation.createdAt,
            invitation.email,
            new Date(invitation.createdAt.getTime() - INVITATION_BUDGET_WINDOW_MS),
          ],
        );
        const seats = rows[0]?.seats ?? 0;
        if (rows[0]?.invited === true) throw new NotCreated({ status: 'invited' });
        if (limit !== null && seats >= limit) throw new NotCreated({ status: 'limit' });
        if ((rows[0]?.made ?? 0) >= perDay) throw new NotCreated({ status: 'budget' });
        const id = randomUUID();
        await client.query(
          `INSERT INTO invitations
             (tenant_id, id, email, token_hash, invited_by, created_at, expires_at, system_role, role_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            tenantId,
            id,
            invitation.email,
            Buffer.from(invitation.tokenHash),
            invitation.invitedBy,
            invitation.createdAt,
            invitation.expiresAt,
            invitation.role?.kind === 'system' ? invitation.role.key : null,
            invitation.role?.kind === 'tenant' ? invitation.role.roleId : null,
          ],
        );
        // As in the event of the member who accepts: a system role the contract lacks is left out.
        const role = invitedRole.safeParse(invitation.role);
        await enqueueInvitationEvent(
          client,
          { tenantId, correlationId, at: invitation.createdAt },
          {
            type: TENANCY_EVENTS.invitationCreated,
            payload: {
              invitationId: id,
              invitedBy: invitation.invitedBy,
              expiresAt: invitation.expiresAt.toISOString(),
              ...(role.success ? { role: role.data } : {}),
            },
          },
        );
        return { status: 'created', id, tenantName: tenant.name };
      }).catch((error: unknown) => {
        if (error instanceof NotCreated) return error.result;
        throw error;
      });
    },

    async revoke(tenantId, id, by, reason, correlationId, at) {
      return withTenantTransaction(pool, tenantId, (client) =>
        withdraw(client, tenantId, id, by, reason, correlationId, at),
      );
    },

    async accept(tenantId, tokenHash, acceptor, correlationId, at): Promise<AcceptResult> {
      return withTenantTransaction(pool, tenantId, async (client) => {
        const tenant = await lockActiveTenant(client, tenantId);
        if (tenant === undefined) return { status: 'invalid' };
        const { rows } = await client.query<InvitationRow>(
          `SELECT id, email, invited_by, created_at, expires_at, system_role, role_id
             FROM invitations
            WHERE tenant_id = $1 AND ${OPEN} AND token_hash = $3 FOR UPDATE`,
          [tenantId, at, Buffer.from(tokenHash)],
        );
        const invitation = rows[0];
        if (invitation === undefined) return { status: 'invalid' };
        // Left open: the user it went to can still accept it.
        if (invitation.email !== acceptor.email) return { status: 'other-address' };
        // Guarded as well as locked: an invitation is used once even if the locks above change.
        const used = await client.query(
          `UPDATE invitations SET accepted_at = $3, accepted_by = $4
            WHERE tenant_id = $1 AND id = $2 AND accepted_at IS NULL AND revoked_at IS NULL`,
          [tenantId, invitation.id, at, acceptor.subject],
        );
        if (used.rowCount !== 1) return { status: 'invalid' };
        const { role } = roleOf(invitation);
        const joined = await insertMembership(client, {
          tenantId,
          subject: acceptor.subject,
          at,
          correlationId,
          ...(role === undefined ? {} : { grant: { role, grantedBy: invitation.invited_by } }),
        });
        await enqueueInvitationEvent(
          client,
          { tenantId, correlationId, at },
          {
            type: TENANCY_EVENTS.invitationAccepted,
            payload: { invitationId: invitation.id, subject: acceptor.subject },
          },
        );
        return { status: joined ? 'accepted' : 'member', tenant };
      });
    },
  };
}
