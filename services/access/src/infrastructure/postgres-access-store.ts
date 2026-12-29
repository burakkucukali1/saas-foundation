// Infrastructure layer: adapters for the application's ports. SQL with parameters only.
// Every query runs in a tenant-scoped transaction (docs/adr/0010): row-level security limits it to
// that tenant even if a query forgot its tenant filter. The filters stay as a second line of defence
// and so that the indexes led by tenant_id are used. A change and the event that reports it are
// written in one transaction (outbox, docs/adr/0012).
import { withTenantTransaction } from '@workspace/db';
import { enqueueEvent } from '@workspace/messaging';
import type pg from 'pg';
import {
  AccessConflictError,
  NotFoundError,
  type AccessStore,
  type StoredGrant,
} from '../application/access.ts';
import type { OutgoingEvent } from '../application/events.ts';
import {
  OWNER_ROLE,
  type Assignment,
  type Role,
  type RoleRef,
  type Scope,
} from '../domain/access.ts';

/** Thrown inside beginRemoval's transaction to roll it back. */
class HoldsRoles extends Error {}

const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';
/** Named in the migration; any other violation (a reused id, an outbox row) stays an error. */
const ROLE_NAME_UNIQUE = 'roles_name_unique';
const ASSIGNMENT_UNIQUE = 'assignments_unique';

function violates(error: unknown, code: string, constraint?: string): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    error.code === code &&
    (constraint === undefined || ('constraint' in error && error.constraint === constraint))
  );
}

interface RoleRow {
  readonly id: string;
  readonly name: string;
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

interface GrantRow {
  readonly system_role: string | null;
  readonly role_id: string | null;
  readonly permissions: string[] | null;
  readonly scope_type: string | null;
  readonly scope_id: string | null;
}

function toRole(row: RoleRow): Role {
  return { id: row.id, name: row.name, permissions: row.permissions, createdAt: row.created_at };
}

/** The table's checks allow exactly one kind of role; anything else is schema drift. */
function toRoleRef(row: { system_role: string | null; role_id: string | null }): RoleRef {
  if (row.system_role !== null) return { kind: 'system', key: row.system_role };
  if (row.role_id !== null) return { kind: 'tenant', roleId: row.role_id };
  throw new Error('An assignment without a role in the database');
}

function toScope(row: { scope_type: string | null; scope_id: string | null }): Scope {
  return row.scope_type !== null && row.scope_id !== null
    ? { kind: 'resource', type: row.scope_type, id: row.scope_id }
    : { kind: 'tenant' };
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

/** Stores roles and assignments in the service's database, through the app role's pool. */
export function postgresAccessStore(pool: pg.Pool): AccessStore {
  return {
    async grantsOf(tenantId, subject) {
      const { rows } = await withTenantTransaction(pool, tenantId, (client) =>
        client.query<GrantRow>(
          `SELECT a.system_role, a.role_id, r.permissions, a.scope_type, a.scope_id
             FROM assignments a
             LEFT JOIN roles r ON r.tenant_id = a.tenant_id AND r.id = a.role_id
            WHERE a.tenant_id = $1 AND a.subject = $2`,
          [tenantId, subject],
        ),
      );
      return rows.map((row): StoredGrant => ({
        role: toRoleRef(row),
        permissions: row.permissions ?? undefined,
        scope: toScope(row),
      }));
    },

    async listRoles(tenantId) {
      const { rows } = await withTenantTransaction(pool, tenantId, (client) =>
        client.query<RoleRow>(
          `SELECT id, name, permissions, created_at FROM roles WHERE tenant_id = $1
            ORDER BY name`,
          [tenantId],
        ),
      );
      return rows.map(toRole);
    },

    async findRole(tenantId, roleId) {
      const { rows } = await withTenantTransaction(pool, tenantId, (client) =>
        client.query<RoleRow>(
          'SELECT id, name, permissions, created_at FROM roles WHERE tenant_id = $1 AND id = $2',
          [tenantId, roleId],
        ),
      );
      const row = rows[0];
      return row === undefined ? undefined : toRole(row);
    },

    async addRole(tenantId, role, event) {
      try {
        await withTenantTransaction(pool, tenantId, async (client) => {
          await client.query(
            `INSERT INTO roles (tenant_id, id, name, permissions, created_at)
             VALUES ($1, $2, $3, $4, $5)`,
            [tenantId, role.id, role.name, role.permissions, role.createdAt],
          );
          // For the audit trail: a new role changes no decision.
          await enqueue(client, tenantId, event);
        });
      } catch (error) {
        if (violates(error, UNIQUE_VIOLATION, ROLE_NAME_UNIQUE)) {
          throw new AccessConflictError(
            `The tenant has a role named ${role.name} already.`,
            'name-taken',
          );
        }
        throw error;
      }
    },

    async removeRole(tenantId, previous, events) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        // Compare and delete: only the version the caller's checks were made against, so the
        // event's "before" is what was deleted. Its assignments go with it (ON DELETE CASCADE); the
        // role events make every service forget the tenant's cached decisions, and audit record it.
        const { rowCount } = await client.query(
          `DELETE FROM roles
            WHERE tenant_id = $1 AND id = $2 AND name = $3 AND permissions = $4`,
          [tenantId, previous.id, previous.name, previous.permissions],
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
        return await withTenantTransaction(pool, tenantId, async (client) => {
          // Compare and set: only the version the caller's checks were made against is replaced.
          const { rowCount } = await client.query(
            `UPDATE roles SET name = $3, permissions = $4
              WHERE tenant_id = $1 AND id = $2 AND name = $5 AND permissions = $6`,
            [
              tenantId,
              previous.id,
              next.name,
              next.permissions,
              previous.name,
              previous.permissions,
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
            `The tenant has a role named ${next.name} already.`,
            'name-taken',
          );
        }
        throw error;
      }
    },

    async listAssignments(tenantId, filter) {
      const { rows } = await withTenantTransaction(pool, tenantId, (client) =>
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
      const { rows } = await withTenantTransaction(pool, tenantId, (client) =>
        client.query<AssignmentRow>(
          `SELECT id, subject, system_role, role_id, scope_type, scope_id, created_at
             FROM assignments WHERE tenant_id = $1 AND id = $2`,
          [tenantId, id],
        ),
      );
      const row = rows[0];
      return row === undefined ? undefined : toAssignment(row);
    },

    async addAssignment(tenantId, assignment, event) {
      const { role, scope } = assignment;
      try {
        await withTenantTransaction(pool, tenantId, async (client) => {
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
          await enqueue(client, tenantId, event);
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
        return await withTenantTransaction(pool, tenantId, async (client) => {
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

    async removeAssignment(tenantId, id, event) {
      return withTenantTransaction(pool, tenantId, async (client) => {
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
        await enqueue(client, tenantId, event);
        return 'removed';
      });
    },
  };
}
