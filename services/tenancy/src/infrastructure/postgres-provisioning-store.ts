// The saga's state and the registry in the tenancy database (docs/adr/0015). Every write runs in the
// tenant's transaction (row-level security, docs/adr/0010), and the events it causes go to the outbox
// in the same transaction (docs/adr/0012). Only the lookup by slug reads across tenants, in a
// transaction that sets app.provisioning (migrations/1766500000000_create-provisioning.sql).
import {
  TENANCY_EVENTS,
  type MemberAddedPayload,
  type MemberRemovedPayload,
  type TenantProvisionedPayload,
} from '@workspace/contracts';
import { withSettingsTransaction, withTenantTransaction } from '@workspace/db';
import { redactString } from '@workspace/logger';
import { enqueueEvent } from '@workspace/messaging';
import type pg from 'pg';
import { SlugTakenError, type ProvisioningStore } from '../application/provisioning.ts';
import {
  PROVISIONING_STEPS,
  SAGA_STATES,
  TENANT_STATUSES,
  type ProvisioningSaga,
} from '../domain/provisioning.ts';
import { PLACEMENTS } from '../domain/tenant.ts';

/** The setting of the lookup policy on tenants. */
export const PROVISIONING_SETTING = 'app.provisioning';

/** Advisory locks of provisioning use this prefix, so they cannot collide with other uses. */
const LOCK_PREFIX = 'tenancy.provisioning:';

interface SagaRow {
  readonly tenant_id: string;
  readonly slug: string;
  readonly name: string;
  readonly placement: string;
  readonly status: string;
  readonly owner_subject: string;
  readonly completed_steps: string[];
  readonly state: string;
  readonly attempts: number;
}

function oneOf<T extends string>(values: readonly T[], value: string, what: string): T {
  const found = values.find((known) => known === value);
  if (found === undefined) throw new Error(`Unknown ${what} in the database`);
  return found;
}

/** Maps a row; a value the domain does not know is schema drift and fails loudly. */
function toSaga(row: SagaRow): ProvisioningSaga {
  return {
    tenantId: row.tenant_id,
    request: {
      slug: row.slug,
      name: row.name,
      owner: row.owner_subject,
      placement: oneOf(PLACEMENTS, row.placement, 'placement'),
    },
    status: oneOf(TENANT_STATUSES, row.status, 'tenant status'),
    state: oneOf(SAGA_STATES, row.state, 'saga state'),
    completedSteps: row.completed_steps.map((step) => oneOf(PROVISIONING_STEPS, step, 'step')),
    attempts: row.attempts,
  };
}

/** The unique constraint on tenants.slug (its default name). */
const SLUG_CONSTRAINT = 'tenants_slug_key';

function isSlugTaken(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    error.code === '23505' &&
    'constraint' in error &&
    error.constraint === SLUG_CONSTRAINT
  );
}

/** The next membership event version (see the migration). */
async function nextMembershipVersion(client: pg.PoolClient): Promise<number> {
  const { rows } = await client.query<{ version: string }>(
    `SELECT nextval('membership_event_versions')::text AS version`,
  );
  const version = Number(rows[0]?.version);
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new Error('The membership event version is out of range.');
  }
  return version;
}

export function postgresProvisioningStore(pool: pg.Pool): ProvisioningStore {
  async function updateSaga(tenantId: string, sql: string, values: unknown[]): Promise<void> {
    await withTenantTransaction(pool, tenantId, (client) =>
      client.query(sql, [tenantId, ...values]),
    );
  }

  return {
    async lock(slug) {
      // A session lock on a connection of its own, held for the whole run; it ends with the session
      // if the process dies.
      const client = await pool.connect();
      try {
        const { rows } = await client.query<{ locked: boolean }>(
          'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked',
          [`${LOCK_PREFIX}${slug}`],
        );
        if (rows[0]?.locked !== true) {
          client.release();
          return undefined;
        }
      } catch (error) {
        client.release(true);
        throw error;
      }
      return async () => {
        try {
          await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [
            `${LOCK_PREFIX}${slug}`,
          ]);
          client.release();
        } catch (error) {
          // Dropping the connection ends the session, and with it the lock.
          client.release(true);
          throw error;
        }
      };
    },

    async findBySlug(slug) {
      const { rows: found } = await withSettingsTransaction(
        pool,
        { [PROVISIONING_SETTING]: 'on' },
        (client) => client.query<{ id: string }>('SELECT id FROM tenants WHERE slug = $1', [slug]),
      );
      const tenantId = found[0]?.id;
      if (tenantId === undefined) return undefined;
      const { rows } = await withTenantTransaction(pool, tenantId, (client) =>
        client.query<SagaRow>(
          `SELECT s.tenant_id, t.slug, t.name, t.placement, t.status, s.owner_subject,
                  s.completed_steps, s.state, s.attempts
             FROM provisioning_sagas s JOIN tenants t ON t.id = s.tenant_id
            WHERE s.tenant_id = $1`,
          [tenantId],
        ),
      );
      const row = rows[0];
      return row === undefined ? undefined : toSaga(row);
    },

    async register(tenantId, request, at) {
      try {
        await withTenantTransaction(pool, tenantId, async (client) => {
          await client.query(
            `INSERT INTO tenants (id, slug, name, placement, status, created_at)
             VALUES ($1, $2, $3, $4, 'provisioning', $5)`,
            [tenantId, request.slug, request.name, request.placement, at],
          );
          await client.query(
            `INSERT INTO provisioning_sagas
               (tenant_id, owner_subject, completed_steps, state, started_at, updated_at)
             VALUES ($1, $2, ARRAY['register'], 'running', $3, $3)`,
            [tenantId, request.owner, at],
          );
        });
      } catch (error) {
        if (isSlugTaken(error)) throw new SlugTakenError();
        throw error;
      }
    },

    async restart(tenantId, at) {
      await withTenantTransaction(pool, tenantId, async (client) => {
        // Only a failed tenant starts again: never take an active one back.
        const { rowCount } = await client.query(
          `UPDATE tenants SET status = 'provisioning' WHERE id = $1 AND status = 'failed'`,
          [tenantId],
        );
        if (rowCount !== 1) throw new Error('Only a failed tenant can be provisioned again.');
        await client.query(
          `UPDATE provisioning_sagas
              SET state = 'running', completed_steps = ARRAY['register'], attempts = attempts + 1,
                  last_error = NULL, updated_at = $2
            WHERE tenant_id = $1`,
          [tenantId, at],
        );
      });
    },

    async completeStep(tenantId, step, at) {
      await updateSaga(
        tenantId,
        `UPDATE provisioning_sagas
            SET completed_steps = array_append(completed_steps, $2), updated_at = $3
          WHERE tenant_id = $1 AND NOT ($2 = ANY (completed_steps))`,
        [step, at],
      );
    },

    async beginCompensation(tenantId, at) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        // The row lock orders this against an activation that may still be committing.
        const { rows } = await client.query<{ status: string }>(
          'SELECT status FROM tenants WHERE id = $1 FOR UPDATE',
          [tenantId],
        );
        const status = rows[0]?.status;
        if (status === undefined) throw new Error('The tenant does not exist.');
        if (status === 'active') return false;
        await client.query(
          `UPDATE provisioning_sagas SET state = 'compensating', updated_at = $2
            WHERE tenant_id = $1`,
          [tenantId, at],
        );
        return true;
      });
    },

    async addOwner(tenantId, subject, correlationId, at) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        await client.query(
          `INSERT INTO memberships (tenant_id, subject, created_at) VALUES ($1, $2, $3)
           ON CONFLICT (tenant_id, subject) DO NOTHING`,
          [tenantId, subject, at],
        );
        const payload: MemberAddedPayload = {
          subject,
          version: await nextMembershipVersion(client),
          systemRole: 'owner',
        };
        const event = await enqueueEvent(client, {
          type: TENANCY_EVENTS.memberAdded,
          tenantId,
          correlationId,
          occurredAt: at,
          payload,
        });
        return event.id;
      });
    },

    async removeOwner(tenantId, subject, correlationId, at) {
      await withTenantTransaction(pool, tenantId, async (client) => {
        await client.query('DELETE FROM memberships WHERE tenant_id = $1 AND subject = $2', [
          tenantId,
          subject,
        ]);
        const payload: MemberRemovedPayload = {
          subject,
          version: await nextMembershipVersion(client),
        };
        await enqueueEvent(client, {
          type: TENANCY_EVENTS.memberRemoved,
          tenantId,
          correlationId,
          occurredAt: at,
          payload,
        });
      });
    },

    async activate(tenantId, placement, correlationId, at) {
      await withTenantTransaction(pool, tenantId, async (client) => {
        // The tenant's row lock orders this against beginCompensation, which takes it too.
        const { rows } = await client.query<{ status: string }>(
          'SELECT status FROM tenants WHERE id = $1 FOR UPDATE',
          [tenantId],
        );
        const status = rows[0]?.status;
        // Active already: an earlier activation committed, and its event is in the outbox.
        if (status === 'active') return;
        if (status !== 'provisioning') throw new Error('The tenant is not being provisioned.');
        // A statement of its own, after the lock: under READ COMMITTED it sees what a
        // beginCompensation that held the lock committed (a join would keep the old saga row).
        const saga = await client.query<{ state: string }>(
          'SELECT state FROM provisioning_sagas WHERE tenant_id = $1 FOR UPDATE',
          [tenantId],
        );
        // A compensating saga is being undone: never activate it, even from a second run.
        if (saga.rows[0]?.state !== 'running') {
          throw new Error('The provisioning saga is not running.');
        }
        await client.query(`UPDATE tenants SET status = 'active' WHERE id = $1`, [tenantId]);
        await client.query(
          `UPDATE provisioning_sagas
              SET state = 'completed', updated_at = $2,
                  completed_steps = array_append(completed_steps, 'activate')
            WHERE tenant_id = $1 AND NOT ('activate' = ANY (completed_steps))`,
          [tenantId, at],
        );
        const payload: TenantProvisionedPayload = { placement };
        await enqueueEvent(client, {
          type: TENANCY_EVENTS.tenantProvisioned,
          tenantId,
          correlationId,
          occurredAt: at,
          payload,
        });
      });
    },

    async fail(tenantId, reason, at) {
      await withTenantTransaction(pool, tenantId, async (client) => {
        // Never an active tenant: once activated, nothing is undone.
        const { rowCount } = await client.query(
          `UPDATE tenants SET status = 'failed' WHERE id = $1 AND status <> 'active'`,
          [tenantId],
        );
        if (rowCount !== 1) return;
        await client.query(
          `UPDATE provisioning_sagas
              SET state = 'failed', completed_steps = '{}', last_error = $2, updated_at = $3
            WHERE tenant_id = $1`,
          [tenantId, redactString(reason).slice(0, 1000), at],
        );
      });
    },
  };
}
