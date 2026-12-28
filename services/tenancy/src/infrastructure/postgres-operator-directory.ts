// The operator's reads (docs/adr/0038). Tenants are read past their members with the app role's
// `app.operator` setting, which only this adapter sets, and which shows tenants and nothing else
// (migrations/1767200000000_create-operator-lookup.sql). Each tenant shown gets its
// `tenancy.operator.acted.v1` (outbox, docs/adr/0012) in the transaction that read it, before
// anything is returned. Members are read in the tenant's transaction, with the record. SQL with
// parameters only.
import { TENANCY_EVENTS, type TenancyOperatorActionPayload } from '@workspace/contracts';
import {
  setTransactionTenant,
  withSettingsTransaction,
  withTenantTransaction,
} from '@workspace/db';
import { enqueueEvent } from '@workspace/messaging';
import type pg from 'pg';
import type { Member } from '../application/members.ts';
import type { OperatorAction, OperatorDirectory, OperatorTenant } from '../application/operator.ts';
import { TENANT_STATUSES, type TenantStatus } from '../domain/provisioning.ts';
import { PLACEMENTS, type Placement } from '../domain/tenant.ts';

/** The setting the operator's lookup policy reads. */
export const OPERATOR_SETTING = 'app.operator';

interface TenantRow {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly placement: string;
  readonly status: string;
  readonly created_at: Date;
}

const COLUMNS = 'id, slug, name, placement, status, created_at';

function oneOf<T extends string>(values: readonly T[], value: string, what: string): T {
  const found = values.find((candidate) => candidate === value);
  // A value the domain does not know is a schema drift: fail loudly, without the value.
  if (found === undefined) throw new Error(`Unknown ${what} in the database`);
  return found;
}

function toTenant(row: TenantRow): OperatorTenant {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    placement: oneOf<Placement>(PLACEMENTS, row.placement, 'tenant placement'),
    status: oneOf<TenantStatus>(TENANT_STATUSES, row.status, 'tenant status'),
    createdAt: row.created_at,
  };
}

function withOperatorTransaction<T>(
  pool: pg.Pool,
  work: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  return withSettingsTransaction(pool, { [OPERATOR_SETTING]: 'on' }, work);
}

async function enqueueAction(
  client: pg.PoolClient,
  tenantId: string,
  action: OperatorAction,
): Promise<void> {
  const payload: TenancyOperatorActionPayload = {
    action: action.action,
    operator: action.operator,
  };
  await enqueueEvent(client, {
    type: TENANCY_EVENTS.operatorActed,
    tenantId,
    correlationId: action.correlationId,
    occurredAt: action.at,
    payload,
  });
}

/**
 * Records the action for each tenant read, in the transaction that read them: the outbox accepts a
 * tenant's row only while the transaction is scoped to that tenant, so it moves from tenant to
 * tenant. All or nothing: a failed record rolls the whole read back.
 */
async function recorded(
  client: pg.PoolClient,
  rows: readonly TenantRow[],
  action: OperatorAction,
): Promise<OperatorTenant[]> {
  const tenants = rows.map(toTenant);
  for (const tenant of tenants) {
    await setTransactionTenant(client, tenant.id);
    await enqueueAction(client, tenant.id, action);
  }
  return tenants;
}

export function postgresOperatorDirectory(pool: pg.Pool): OperatorDirectory {
  return {
    listTenants(limit, afterSlug, action) {
      return withOperatorTransaction(pool, async (client) => {
        // '' sorts before every slug, so the first page needs no second query text.
        const { rows } = await client.query<TenantRow>(
          `SELECT ${COLUMNS} FROM tenants WHERE slug > coalesce($1, '') ORDER BY slug LIMIT $2`,
          [afterSlug ?? null, limit],
        );
        return recorded(client, rows, action);
      });
    },

    findTenant(ref, action) {
      return withOperatorTransaction(pool, async (client) => {
        const { rows } =
          'id' in ref
            ? await client.query<TenantRow>(`SELECT ${COLUMNS} FROM tenants WHERE id = $1`, [
                ref.id,
              ])
            : await client.query<TenantRow>(`SELECT ${COLUMNS} FROM tenants WHERE slug = $1`, [
                ref.slug,
              ]);
        const [found] = await recorded(client, rows, action);
        return found;
      });
    },

    async listMembers(tenantId, action) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        const { rowCount } = await client.query('SELECT 1 FROM tenants WHERE id = $1', [tenantId]);
        if (rowCount !== 1) return undefined;
        await enqueueAction(client, tenantId, action);
        const { rows } = await client.query<{ subject: string; created_at: Date }>(
          `SELECT subject, created_at FROM memberships
            WHERE tenant_id = $1 ORDER BY created_at, subject`,
          [tenantId],
        );
        return rows.map((row): Member => ({ subject: row.subject, since: row.created_at }));
      });
    },
  };
}
