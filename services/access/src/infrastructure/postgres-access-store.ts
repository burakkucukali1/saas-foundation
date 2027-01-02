// Infrastructure layer: adapters for the application's ports. SQL with parameters only.
// Every query runs in a tenant-scoped transaction (docs/adr/0010): row-level security limits it to
// that tenant even if a query forgot its tenant filter. The filters stay as a second line of defence
// and so that the indexes led by tenant_id are used. A change and the event that reports it are
// written in one transaction (outbox, docs/adr/0012).
import { withTenantTransaction } from '@workspace/db';
import { enqueueEvent } from '@workspace/messaging';
import type pg from 'pg';
import { AccessConflictError, NotFoundError, type AccessStore } from '../application/access.ts';
import type { OutgoingEvent } from '../application/events.ts';
import { OWNER_ROLE, type Assignment, type Role } from '../domain/access.ts';
import { selectGrants, selectGrantsOfAll, toRoleRef, toScope } from './grants.ts';
import { lockTenant } from './tenant-lock.ts';

/** Thrown inside beginRemoval's transaction to roll it back. */
class HoldsRoles extends Error {}

const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';
/**
 * Named in the migrations: the key's, and one per language. Any other violation (a reused id, an
 * outbox row) stays an error.
 */
const ROLE_NAME_UNIQUE = /^roles_name_(?:[a-z]{2}_)?unique$/;
const ASSIGNMENT_UNIQUE = /^assignments_unique$/;

/** A role an instance of the version before made has no names: its key was its name. */
const NAMES = "COALESCE(names, jsonb_build_object('en', name, 'de', name, 'tr', name))";
/** The column `name` holds the role's key (docs/adr/0060). */
const ROLE_COLUMNS = `id, name AS key, ${NAMES} AS names, permissions, created_at`;

function violates(error: unknown, code: string, constraint?: RegExp): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    error.code === code &&
    (constraint === undefined ||
      ('constraint' in error &&
        typeof error.constraint === 'string' &&
        constraint.test(error.constraint)))
  );
}

interface RoleRow {
  readonly id: string;
  readonly key: string;
  readonly names: Record<string, string>;
  readonly permissions: string[];
  readonly created_at: Date;
}

interface AssignmentRow {
  readonly id: string;
  readonly subject: string;
  readonly system_role: string | null;
  readonly role_id: string | null;
  readonly scope_type: string | null;
  readonly scope_id: string | null;
  readonly created_at: Date;
}

function toRole(row: RoleRow): Role {
  const { id, key, names, permissions, created_at: createdAt } = row;
  return { id, key, names, permissions, createdAt };
}

function toAssignment(row: AssignmentRow): Assignment {
  return {
    id: row.id,
    subject: row.subject,
    role: toRoleRef(row),
    scope: toScope(row),
    createdAt: row.created_at,
  };
}

async function enqueue(
  client: pg.PoolClient,
  tenantId: string,
  event: OutgoingEvent,
): Promise<void> {
  // Same transaction: the outbox relay publishes the event once this commits.
  await enqueueEvent(client, { ...event, tenantId });
}

async function enqueueAll(
  client: pg.PoolClient,
  tenantId: string,
  events: readonly OutgoingEvent[],
): Promise<void> {
  for (const event of events) await enqueue(client, tenantId, event);
}

async function roleExists(
  client: pg.PoolClient,
  tenantId: string,
  roleId: string,
): Promise<boolean> {
  const { rowCount } = await client.query('SELECT 1 FROM roles WHERE tenant_id = $1 AND id = $2', [
    tenantId,
    roleId,
  ]);
  return rowCount === 1;
}

/** Runs work in a transaction of the tenant: one of its own, or the one that is open. */
type TenantTransaction = <T>(
  tenantId: string,
  work: (client: pg.PoolClient) => Promise<T>,
) => Promise<T>;

/** Stores roles and assignments in the service's database, through the app role's pool. */
export function postgresAccessStore(pool: pg.Pool): AccessStore {
  return {
    ...recordsIn((tenantId, work) => withTenantTransaction(pool, tenantId, work)),

    exclusively(tenantId, work) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        await lockTenant(client, tenantId);
        // The open transaction is the tenant's: row-level security holds whatever id `work` passes.
        return work(recordsIn((_tenantId, part) => part(client)));
      });
    },
  };
}

function recordsIn(transaction: TenantTransaction): Omit<AccessStore, 'exclusively'> {
  return {
    async grantsOf(tenantId, subject) {
      return transaction(tenantId, (client) => selectGrants(client, tenantId, subject));
    },

    async grantsOfAll(tenantId, subjects) {
      return transaction(tenantId, (client) => selectGrantsOfAll(client, tenantId, subjects));
    },

    async listRoles(tenantId) {
      const { rows } = await transaction(tenantId, (client) =>
        client.query<RoleRow>(
          `SELECT ${ROLE_COLUMNS} FROM roles WHERE tenant_id = $1 ORDER BY created_at, id`,
          [tenantId],
        ),
      );
      return rows.map(toRole);
    },

    async findRole(tenantId, roleId) {
      const { rows } = await transaction(tenantId, (client) =>
        client.query<RoleRow>(
          `SELECT ${ROLE_COLUMNS} FROM roles WHERE tenant_id = $1 AND id = $2`,
          [tenantId, roleId],
        ),
      );
      const row = rows[0];
      return row === undefined ? undefined : toRole(row);
    },

    async addRole(tenantId, role, event) {
      try {
        await transaction(tenantId, async (client) => {
          await client.query(
            `INSERT INTO roles (tenant_id, id, name, names, permissions, created_at)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [tenantId, role.id, role.key, role.names, role.permissions, role.createdAt],
          );
          // For the audit trail: a new role changes no decision.
          await enqueue(client, tenantId, event);
        });
      } catch (error) {
        if (violates(error, UNIQUE_VIOLATION, ROLE_NAME_UNIQUE)) {
          throw new AccessConflictError(
            'The tenant has a role of this name already.',
            'name-taken',
          );
        }
        throw error;
      }
    },

    async removeRole(tenantId, previous, events) {
      return transaction(tenantId, async (client) => {
        // Compare and delete: only the version the caller's checks were made against, so the
        // event's "before" is what was deleted. Its assignments go with it (ON DELETE CASCADE); the
        // role events make every service forget the tenant's cached decisions, and audit record it.
        const { rowCount } = await client.query(
          `DELETE FROM roles
            WHERE tenant_id = $1 AND id = $2 AND ${NAMES} = $3::jsonb AND permissions = $4
              AND name = $5`,
          [tenantId, previous.id, previous.names, previous.permissions, previous.key],
        );
        if (rowCount === 1) {
          await enqueueAll(client, tenantId, events);
          return 'removed';
        }
        return (await roleExists(client, tenantId, previous.id)) ? 'stale' : 'missing';
      });
    },

    async updateRole(tenantId, previous, next, events) {
      try {
        return await transaction(tenantId, async (client) => {
          // Compare and set: only the version the caller's checks were made against is replaced.
          const { rowCount } = await client.query(
            `UPDATE roles SET names = $3, permissions = $4
              WHERE tenant_id = $1 AND id = $2 AND ${NAMES} = $5::jsonb AND permissions = $6
                AND name = $7`,
            [
              tenantId,
              previous.id,
              next.names,
              next.permissions,
              previous.names,
              previous.permissions,
              previous.key,
            ],
          );
          if (rowCount === 1) {
            // Every service forgets the tenant's cached decisions, and audit records the change.
            await enqueueAll(client, tenantId, events);
            return 'updated';
          }
          return (await roleExists(client, tenantId, previous.id)) ? 'stale' : 'missing';
        });
      } catch (error) {
        if (violates(error, UNIQUE_VIOLATION, ROLE_NAME_UNIQUE)) {
          throw new AccessConflictError(
            'The tenant has a role of this name already.',
            'name-taken',
          );
        }
        throw error;
      }
    },

    async listAssignments(tenantId, filter) {
      const { rows } = await transaction(tenantId, (client) =>
        // NULL parameters mean "any subject" and "no limit".
        client.query<AssignmentRow>(
          `SELECT id, subject, system_role, role_id, scope_type, scope_id, created_at
             FROM assignments
            WHERE tenant_id = $1 AND ($2::text IS NULL OR subject = $2)
            ORDER BY created_at, id
            LIMIT $3`,
          [tenantId, filter.subject ?? null, filter.limit ?? null],
        ),
      );
      return rows.map(toAssignment);
    },

    async findAssignment(tenantId, id) {
      const { rows } = await transaction(tenantId, (client) =>
        client.query<AssignmentRow>(
          `SELECT id, subject, system_role, role_id, scope_type, scope_id, created_at
             FROM assignments WHERE tenant_id = $1 AND id = $2`,
          [tenantId, id],
        ),
      );
      const row = rows[0];
      return row === undefined ? undefined : toAssignment(row);
    },

    async addAssignment(tenantId, assignment, events) {
      const { role, scope } = assignment;
      try {
        await transaction(tenantId, async (client) => {
          // Locks the subject's row (creating it at version 0 when no membership event came yet),
          // as beginRemoval does: one of the two waits, then sees the other's result.
          const { rows } = await client.query<{ removing: boolean }>(
            `INSERT INTO membership_versions (tenant_id, subject, version) VALUES ($1, $2, 0)
             ON CONFLICT (tenant_id, subject) DO UPDATE SET removing = membership_versions.removing
             RETURNING removing`,
            [tenantId, assignment.subject],
          );
          if (rows[0]?.removing !== false) {
            throw new AccessConflictError('The subject is being removed from the tenant.');
          }
          await client.query(
            `INSERT INTO assignments
               (tenant_id, id, subject, system_role, role_id, scope_type, scope_id, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
              tenantId,
              assignment.id,
              assignment.subject,
              role.kind === 'system' ? role.key : null,
              role.kind === 'tenant' ? role.roleId : null,
              scope.kind === 'resource' ? scope.type : null,
              scope.kind === 'resource' ? scope.id : null,
              assignment.createdAt,
            ],
          );
          await enqueueAll(client, tenantId, events);
        });
      } catch (error) {
        if (violates(error, UNIQUE_VIOLATION, ASSIGNMENT_UNIQUE)) {
          throw new AccessConflictError('The subject has this role for this scope already.');
        }
        // The foreign key carries the tenant: a role of another tenant is as absent as a deleted one.
        if (violates(error, FOREIGN_KEY_VIOLATION) && role.kind === 'tenant') {
          throw new NotFoundError(`Role ${role.roleId}`);
        }
        throw error;
      }
    },

    async beginRemoval(tenantId, subject, version) {
      try {
        return await transaction(tenantId, async (client) => {
          const { rowCount } = await client.query(
            `INSERT INTO membership_versions (tenant_id, subject, version, removing)
             VALUES ($1, $2, $3, true)
             ON CONFLICT (tenant_id, subject) DO UPDATE SET version = EXCLUDED.version, removing = true
             WHERE membership_versions.version < EXCLUDED.version`,
            [tenantId, subject, version],
          );
          if (rowCount !== 1) return 'stale';
          // Under the row lock: an assignment given before it is committed and seen here; one given
          // after it waits for this transaction and then finds the reservation.
          const { rowCount: held } = await client.query(
            'SELECT 1 FROM assignments WHERE tenant_id = $1 AND subject = $2 LIMIT 1',
            [tenantId, subject],
          );
          // Rolls the reservation back.
          if (held !== 0) throw new HoldsRoles();
          return 'begun';
        });
      } catch (error) {
        if (error instanceof HoldsRoles) return 'holds-roles';
        throw error;
      }
    },

    async removeAssignment(tenantId, id, events) {
      return transaction(tenantId, async (client) => {
        // Locks the tenant-wide owners first: a second removal waits here, then sees the first one's
        // result, so the last owner always stays.
        const owners = await client.query<{ target: boolean }>(
          `SELECT id = $3::uuid AS target FROM assignments
            WHERE tenant_id = $1 AND system_role = $2 AND scope_type IS NULL
            FOR UPDATE`,
          [tenantId, OWNER_ROLE, id],
        );
        const isOwner = owners.rows.some((row) => row.target);
        if (isOwner && owners.rows.length <= 1) return 'last-owner';
        const { rowCount } = await client.query(
          'DELETE FROM assignments WHERE tenant_id = $1 AND id = $2',
          [tenantId, id],
        );
        if (rowCount !== 1) return 'missing';
        await enqueueAll(client, tenantId, events);
        return 'removed';
      });
    },
  };
}
