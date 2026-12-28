import type { Logger } from '@workspace/logger';
import type pg from 'pg';
import { MIGRATIONS_SCHEMA } from './migrations.ts';
import { withTransaction } from './pool.ts';

// Tenant isolation in PostgreSQL (docs/adr/0010). Tables with tenant data have row-level security,
// ENABLED and FORCED, with policies that read the transaction's settings:
//   tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
// A transaction without the setting therefore sees no rows: a missing tenant never means "all".

/** The setting the tenant policies read; set per transaction only, never per session. */
const TENANT_SETTING = 'app.tenant_id';

const SETTING_NAME = /^app\.[a-z][a-z0-9_]*$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Transaction settings that cannot be used: an invalid name, an empty value, a tenant id that is not a UUID. */
export class TransactionSettingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TransactionSettingError';
  }
}

/**
 * Runs `work` in one transaction whose first statement sets each `app.*` setting with
 * `set_config(name, value, true)`: the settings end with the transaction (COMMIT or ROLLBACK), so a
 * pooled connection never carries them to its next user. Values must not be empty; an empty value
 * would read as "no setting" in the policies anyway. `app.tenant_id` must be a UUID.
 */
export async function withSettingsTransaction<T>(
  pool: pg.Pool,
  settings: Readonly<Record<string, string>>,
  work: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const entries = Object.entries(settings);
  if (entries.length === 0) throw new TransactionSettingError('No settings given.');
  for (const [name, value] of entries) {
    if (!SETTING_NAME.test(name))
      throw new TransactionSettingError(`Invalid setting name ${name}.`);
    if (value.length === 0) throw new TransactionSettingError(`Empty value for ${name}.`);
    if (name === TENANT_SETTING && !UUID.test(value)) {
      throw new TransactionSettingError('The tenant id must be a UUID.');
    }
  }
  // One statement, parameters only: set_config(name, value, is_local => true) for every pair.
  const calls = entries.map(
    (_entry, index) => `set_config($${String(2 * index + 1)}, $${String(2 * index + 2)}, true)`,
  );
  return withTransaction(pool, async (client) => {
    await client.query(
      `SELECT ${calls.join(', ')}`,
      entries.flatMap(([name, value]) => [name, value]),
    );
    return work(client);
  });
}

/**
 * Runs `work` in one transaction scoped to `tenantId`: row-level security then shows and accepts
 * only that tenant's rows, whatever the queries say. The caller must have resolved the tenant on the
 * server and checked the user's membership; this function only scopes the data.
 */
export async function withTenantTransaction<T>(
  pool: pg.Pool,
  tenantId: string,
  work: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  if (!UUID.test(tenantId)) throw new TransactionSettingError('The tenant id must be a UUID.');
  return withSettingsTransaction(pool, { [TENANT_SETTING]: tenantId.toLowerCase() }, work);
}

/**
 * Scopes the rest of an open transaction to `tenantId`, with `set_config(..., true)` as
 * withTenantTransaction does. For work that moves from tenant to tenant in one transaction, such as
 * the operator's records (docs/adr/0038); the caller must have resolved each tenant on the server.
 */
export async function setTransactionTenant(
  client: Pick<pg.PoolClient, 'query'>,
  tenantId: string,
): Promise<void> {
  if (!UUID.test(tenantId)) throw new TransactionSettingError('The tenant id must be a UUID.');
  await client.query('SELECT set_config($1, $2, true)', [TENANT_SETTING, tenantId.toLowerCase()]);
}

interface RoleRow {
  readonly role: string;
  readonly superuser: boolean;
  readonly bypassrls: boolean;
}

interface RelationRow {
  readonly name: string;
  readonly kind: string;
  readonly enabled: boolean;
  readonly forced: boolean;
  readonly owned: boolean;
  readonly truncate: boolean;
}

/**
 * What would let the current connection's role read past row-level security. Empty when isolation
 * holds. Run it with the runtime role (`<service>_app`). It reports:
 * - a superuser or BYPASSRLS role, or one that is a member of such a role (and could SET ROLE to it);
 * - a relation outside the system schemas that the role owns, directly or through a role it is a
 *   member of;
 * - a table the role may TRUNCATE: TRUNCATE ignores row-level security;
 * - a table outside the system schemas and the migration history without row-level security ENABLED
 *   and FORCED, whether or not the role has privileges on it (it might reach it through a view or a
 *   function), and any such table it does have privileges on;
 * - a materialized view or foreign table the role may read: neither can have row-level security.
 * Temporary tables are left out; SECURITY DEFINER functions and views are not judged (docs/adr/0010).
 */
export async function rowSecurityProblems(db: Pick<pg.Pool, 'query'>): Promise<string[]> {
  const roles = await db.query<RoleRow>(
    `SELECT r.rolname AS role, r.rolsuper AS superuser, r.rolbypassrls AS bypassrls
       FROM pg_roles r
      WHERE pg_has_role(current_user, r.oid, 'MEMBER') AND (r.rolname = current_user OR r.rolsuper OR r.rolbypassrls)
      ORDER BY r.rolname <> current_user, r.rolname`,
  );
  const relations = await db.query<RelationRow>(
    `SELECT c.oid::regclass::text AS name, c.relkind::text AS kind,
            c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
            pg_has_role(current_user, c.relowner, 'MEMBER') AS owned,
            c.relkind IN ('r', 'p') AND has_table_privilege(current_user, c.oid, 'TRUNCATE') AS truncate
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p', 'm', 'f', 'v')
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp\\_%'
        AND (pg_has_role(current_user, c.relowner, 'MEMBER')
             OR has_table_privilege(current_user, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
             OR (c.relkind IN ('r', 'p') AND n.nspname <> $1))
      ORDER BY 1`,
    [MIGRATIONS_SCHEMA],
  );
  const problems: string[] = [];
  const self = roles.rows[0];
  if (self?.role === undefined) return ['the current role could not be read'];
  for (const role of roles.rows) {
    const who = role === self ? role.role : `${self.role} is a member of ${role.role}, which`;
    if (role.superuser) problems.push(`${who} is a superuser`);
    if (role.bypassrls) problems.push(`${who} has BYPASSRLS`);
  }
  for (const relation of relations.rows) {
    if (relation.owned) problems.push(`${self.role} owns ${relation.name}`);
    if (relation.truncate) {
      problems.push(`${self.role} may TRUNCATE ${relation.name}, which ignores row-level security`);
    }
    if (relation.kind === 'm') {
      problems.push(`materialized view ${relation.name} cannot have row-level security`);
    } else if (relation.kind === 'f') {
      problems.push(`foreign table ${relation.name} is not under row-level security`);
    } else if (relation.kind === 'r' || relation.kind === 'p') {
      if (!relation.enabled) problems.push(`table ${relation.name} has no row-level security`);
      else if (!relation.forced) {
        problems.push(`table ${relation.name} does not FORCE row-level security`);
      }
    }
  }
  return problems;
}

/**
 * Readiness check for createHttpApp: the service is not ready while rowSecurityProblems() finds
 * anything, so a role or table that changes while the service runs takes it out of a load balancer
 * that respects readiness. rowSecurityHoldsAtStartup() covers the start.
 */
export function rowSecurityReadiness(pool: Pick<pg.Pool, 'query'>): () => Promise<void> {
  return async () => {
    const problems = await rowSecurityProblems(pool);
    if (problems.length > 0) {
      throw new Error(`Row-level security does not hold: ${problems.join('; ')}`);
    }
  };
}

/**
 * Checks row-level security before a service starts serving. Returns false, after logging the
 * problems, when rowSecurityProblems() finds any: the caller must not start. When the database
 * cannot be reached it logs a warning and returns true; the readiness check then keeps the service
 * out of traffic until the database answers and the check passes.
 */
export async function rowSecurityHoldsAtStartup(
  pool: Pick<pg.Pool, 'query'>,
  logger: Pick<Logger, 'warn' | 'error'>,
): Promise<boolean> {
  let problems: string[];
  try {
    problems = await rowSecurityProblems(pool);
  } catch (error) {
    if (databaseUnavailable(error)) {
      logger.warn(
        { err: error },
        'row-level security not checked at startup: database unavailable',
      );
      return true;
    }
    logger.error({ err: error }, 'row-level security could not be checked; refusing to start');
    return false;
  }
  if (problems.length > 0) {
    logger.error({ problems }, 'row-level security does not hold; refusing to start');
    return false;
  }
  return true;
}

const NETWORK_ERRORS: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
]);

/**
 * Whether an error means the database cannot be reached or is not accepting connections yet:
 * a network error, SQLSTATE class 08 (connection exception) or 57P03 (cannot connect now), or the
 * pool timing out while connecting. Anything else (an SQL or permission error) is not.
 */
export function databaseUnavailable(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: unknown }).code;
  if (
    typeof code === 'string' &&
    (NETWORK_ERRORS.has(code) || code.startsWith('08') || code === '57P03')
  ) {
    return true;
  }
  return /timeout exceeded when trying to connect|Connection terminated/i.test(error.message);
}
