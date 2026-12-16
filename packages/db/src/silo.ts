// Silo placement (docs/adr/0015): a tenant placed in a silo gets its own database for every service
// that holds tenant data, on the same server as the service's database and with the same roles:
//   <service>_<tenant id as 32 hex digits>   owned by <service>_migrator, CONNECT for <service>_app.
// The privileges are those infra/postgres/init/10-service-databases.sh gives the service's database,
// so the service's migrations and row-level security work there unchanged. Every table keeps its
// tenant_id column, so a tenant can still move between pool and silo.
import type pg from 'pg';

const SERVICE_NAME = /^[a-z][a-z0-9]{1,29}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertService(service: string): void {
  if (!SERVICE_NAME.test(service)) throw new Error(`Invalid service name: ${service}`);
}

/** `<service>_<32 hex digits>`: at most 63 characters, PostgreSQL's limit for names. */
export function siloDatabaseName(service: string, tenantId: string): string {
  assertService(service);
  if (!UUID.test(tenantId)) throw new Error('The tenant id must be a UUID.');
  return `${service}_${tenantId.replace(/-/g, '').toLowerCase()}`;
}

/** Whether `database` is the service's own database or one of its silo databases. */
export function isServiceDatabase(service: string, database: string): boolean {
  assertService(service);
  return database === service || new RegExp(`^${service}_[0-9a-f]{32}$`).test(database);
}

function quoteIdentifier(name: string): string {
  // Names reach here only after the checks above (lowercase letters, digits, underscores).
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(name)) throw new Error(`Unexpected identifier: ${name}`);
  return `"${name}"`;
}

/** Connects to `database` with the same credentials and server as `connectionString`. */
export function withDatabase(connectionString: string, database: string): string {
  const url = new URL(connectionString);
  url.pathname = `/${encodeURIComponent(database)}`;
  return url.toString();
}

export interface SiloDatabaseOptions {
  /**
   * A pool of a role that may create databases owned by the service's migrator: a superuser locally,
   * a provisioning role elsewhere. Connected to a maintenance database (`postgres`).
   */
  readonly admin: pg.Pool;
  /** Opens a connection to another database with the admin's credentials (used once, then closed). */
  readonly connectAdmin: (database: string) => Promise<pg.Client>;
  readonly service: string;
  readonly tenantId: string;
}

/**
 * Creates the silo database with the service database's privileges. Idempotent: an existing database
 * of that name gets its owner and privileges applied again. Migrations are a separate step
 * (runMigrations with `database`).
 */
export async function createSiloDatabase(options: SiloDatabaseOptions): Promise<string> {
  const { admin, service } = options;
  const database = siloDatabaseName(service, options.tenantId);
  const db = quoteIdentifier(database);
  const migrator = quoteIdentifier(`${service}_migrator`);
  const app = quoteIdentifier(`${service}_app`);
  const { rowCount } = await admin.query('SELECT FROM pg_database WHERE datname = $1', [database]);
  if (rowCount === 0) {
    try {
      // template0: nothing an operator added to template1 lands in a tenant's database.
      await admin.query(`CREATE DATABASE ${db} OWNER ${migrator} TEMPLATE template0`);
    } catch (error) {
      // Another run created it at the same moment: fine, the statements below apply to it.
      const duplicate =
        typeof error === 'object' && error !== null && 'code' in error && error.code === '42P04';
      if (!duplicate) throw error;
    }
  }
  await admin.query(`ALTER DATABASE ${db} OWNER TO ${migrator}`);
  await admin.query(`REVOKE ALL ON DATABASE ${db} FROM PUBLIC`);
  await admin.query(`REVOKE ALL ON DATABASE ${db} FROM ${app}`);
  await admin.query(`GRANT CONNECT ON DATABASE ${db} TO ${app}`);

  const client = await options.connectAdmin(database);
  try {
    for (const statement of [
      `ALTER SCHEMA public OWNER TO ${migrator}`,
      'REVOKE ALL ON SCHEMA public FROM PUBLIC',
      `GRANT USAGE ON SCHEMA public TO ${app}`,
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${migrator} REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC`,
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${migrator} IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${app}`,
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${migrator} IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${app}`,
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${migrator} IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO ${app}`,
    ]) {
      await client.query(statement);
    }
  } finally {
    await client.end();
  }
  return database;
}

/** Drops the silo database, closing its connections. Idempotent. Its data is gone: compensation only. */
export async function dropSiloDatabase(
  options: Pick<SiloDatabaseOptions, 'admin' | 'service' | 'tenantId'>,
): Promise<void> {
  const database = siloDatabaseName(options.service, options.tenantId);
  await options.admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(database)} WITH (FORCE)`);
}

/**
 * The service's silo databases: those named `<service>_<32 hex>` and owned by its migrator. Any
 * role may list databases; the owner check keeps out a database someone else created with that name.
 */
export async function listSiloDatabases(pool: pg.Pool, service: string): Promise<string[]> {
  assertService(service);
  const { rows } = await pool.query<{ datname: string }>(
    `SELECT d.datname FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba
      WHERE r.rolname = $1 AND d.datname ~ $2 ORDER BY d.datname`,
    [`${service}_migrator`, `^${service}_[0-9a-f]{32}$`],
  );
  return rows.map((row) => row.datname);
}
