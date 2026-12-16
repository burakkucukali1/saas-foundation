import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Logger } from '@workspace/logger';
import { runner } from 'node-pg-migrate';
import pg from 'pg';
import { isServiceDatabase } from './silo.ts';
import { topLevelStatements } from './sql-statements.ts';

/** `<13-digit millisecond timestamp>_<name>.sql`, for example `1765800000000_create-tenants.sql`. */
const MIGRATION_FILE = /^(\d{13})_[a-z0-9][a-z0-9_-]*\.sql$/;
const SERVICE_NAME = /^[a-z][a-z0-9_]*$/;
/**
 * Section markers as node-pg-migrate finds them. Without markers the whole file is the (up)
 * migration. A down section is refused: migrations are forward-only (docs/adr/0004). An up marker is
 * refused too, because node-pg-migrate silently drops everything above it.
 */
const SECTION_MARKER = /^\s*--[\s-]*(up|down)\s+migration/im;
/** Each migration runs in its own transaction; a statement that ends or splits it is refused. */
const TRANSACTION_CONTROL =
  /^(BEGIN|START TRANSACTION|COMMIT|END|ABORT|ROLLBACK(?! TO\b)|PREPARE TRANSACTION)\b/i;
/** SQL-standard bodies contain `;` that the scanner cannot place; dollar-quoted bodies are required. */
const BEGIN_ATOMIC = /\bBEGIN ATOMIC\b/i;
/**
 * All migrations of a run share one connection, so session state set by one would leak into the
 * next ones (search_path, timeouts, role). Only transaction-scoped SET LOCAL is allowed, and not for
 * the role, which would let objects be created with another owner.
 */
const SESSION_STATE = /^(SET(?! LOCAL\b)|RESET|DISCARD|SET LOCAL (ROLE|SESSION AUTHORIZATION))\b/i;

/**
 * Applied to the migration connection before the runner starts, so the connection string cannot
 * change them. Timeouts: same values as the role defaults (infra/postgres/init); a migration may
 * override them with SET LOCAL. String handling: the statement checks read backslashes in '...'
 * literals as plain characters, which holds only with standard_conforming_strings on.
 */
const MIGRATION_SESSION = [
  "SET lock_timeout = '5s'",
  "SET statement_timeout = '15min'",
  'SET standard_conforming_strings = on',
  'SET backslash_quote = off',
];

/**
 * Top-level arguments of every `set_config(...)` call in a scanned statement (literals are already
 * blanked out). Nested calls are kept whole, so their commas do not count.
 */
function setConfigCalls(statement: string): string[][] {
  const calls: string[][] = [];
  for (const match of statement.matchAll(/\bset_config\s*\(/gi)) {
    const args: string[] = [];
    let depth = 1;
    let current = '';
    for (const char of statement.slice(match.index + match[0].length)) {
      if (char === '(') depth += 1;
      if (char === ')') depth -= 1;
      if (depth === 0) break;
      if (char === ',' && depth === 1) {
        args.push(current.trim());
        current = '';
      } else {
        current += char;
      }
    }
    args.push(current.trim());
    calls.push(args);
  }
  return calls;
}

/** Only transaction-scoped set_config(name, value, true) is allowed; anything else may leak. */
function changesSessionConfig(statement: string): boolean {
  return setConfigCalls(statement).some((args) => args[2]?.toLowerCase() !== 'true');
}

/**
 * Bookkeeping lives outside `public`: the app role's default privileges cover `public` (docs/adr/0005),
 * and the app role must not be able to change migration history.
 */
export const MIGRATIONS_SCHEMA = 'migrations';
export const MIGRATIONS_TABLE = 'pgmigrations';

export interface RunMigrationsOptions {
  /**
   * Service name; migrations must connect as `<service>_migrator` to the database `<service>` or
   * one of its silo databases `<service>_<32 hex>` (silo.ts).
   */
  readonly service: string;
  /** Connection string of `<service>_migrator` for the service's database or a silo database. */
  readonly connectionString: string;
  /** Directory with the service's forward-only `.sql` migrations. */
  readonly directory: string;
  readonly logger: Logger;
}

export class MigrationRoleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationRoleError';
  }
}

/**
 * `ALTER TABLE [IF EXISTS] [ONLY] name <action> ROW LEVEL SECURITY` on its own, where the action is
 * NO FORCE, FORCE, DISABLE or ENABLE (docs/adr/0011).
 */
const RLS_STATEMENT =
  /^ALTER TABLE (?:IF EXISTS )?(?:ONLY )?(?!(?:NO|FORCE|DISABLE|ENABLE) )([A-Za-z_][A-Za-z0-9_$]*(?:\.[A-Za-z_][A-Za-z0-9_$]*)?) (NO FORCE|FORCE|DISABLE|ENABLE) ROW LEVEL SECURITY$/i;
/** Actions that lift row-level security, each with the action that restores it. */
const LIFTS = [
  { lift: 'NO FORCE', restore: 'FORCE' },
  { lift: 'DISABLE', restore: 'ENABLE' },
] as const;

/**
 * A table whose row-level security a migration lifts (NO FORCE, DISABLE) must get it back in the
 * same migration (docs/adr/0011); otherwise its owner reads past it after the commit. Best effort:
 * statements inside DO blocks and dynamic SQL are not seen; the services' startup and readiness
 * checks (docs/adr/0010) catch what this misses.
 */
function liftProblems(file: string, statements: readonly string[]): string[] {
  const problems: string[] = [];
  for (const { lift, restore } of LIFTS) {
    const lifted = new Set<string>();
    const anywhere = new RegExp(
      `\\b${lift.replace(' ', '\\s+')}\\s+ROW\\s+LEVEL\\s+SECURITY\\b`,
      'i',
    );
    for (const statement of statements) {
      const match = RLS_STATEMENT.exec(statement);
      const table = match?.[1]?.toLowerCase().replace(/^public\./, '');
      const action = match?.[2]?.toUpperCase();
      if (table === undefined || action === undefined) {
        if (anywhere.test(statement)) {
          problems.push(
            `${file}: write ${lift} ROW LEVEL SECURITY as its own ALTER TABLE statement with an unquoted table name`,
          );
        }
      } else if (action === restore) {
        lifted.delete(table);
      } else if (action === lift) {
        lifted.add(table);
      }
    }
    for (const table of lifted) {
      problems.push(
        `${file}: ${lift} ROW LEVEL SECURITY on ${table} needs a later ${restore} in the same migration`,
      );
    }
  }
  return problems;
}

function statementProblems(file: string, content: string): string[] {
  const statements = topLevelStatements(content);
  if (statements.some((statement) => BEGIN_ATOMIC.test(statement))) {
    return [`${file}: BEGIN ATOMIC bodies are not supported; write the body with dollar quotes`];
  }
  const problems: string[] = [];
  for (const statement of statements) {
    const head = statement.slice(0, 40);
    if (TRANSACTION_CONTROL.test(statement)) {
      problems.push(
        `${file}: must not control the transaction (${head}); write function bodies with dollar quotes`,
      );
    } else if (SESSION_STATE.test(statement) || changesSessionConfig(statement)) {
      problems.push(`${file}: must not change session state (${head}); use SET LOCAL`);
    }
  }
  problems.push(...liftProblems(file, statements));
  return problems;
}

/**
 * Throws unless every file in the directory is a plain, forward-only SQL migration with a valid,
 * unique timestamp, and no statement that ends the surrounding transaction or changes session state.
 */
export function assertSqlMigrations(directory: string): void {
  const files = readdirSync(directory).filter((file) => !file.startsWith('.'));
  const problems: string[] = [];
  const seen = new Map<string, string>();
  for (const file of files) {
    const match = MIGRATION_FILE.exec(file);
    const timestamp = match?.[1];
    if (timestamp === undefined) {
      problems.push(`${file}: name must be <13-digit timestamp>_<name>.sql`);
      continue;
    }
    const previous = seen.get(timestamp);
    if (previous !== undefined) problems.push(`${file}: same timestamp as ${previous}`);
    seen.set(timestamp, file);

    const content = readFileSync(path.join(directory, file), 'utf8');
    const marker = SECTION_MARKER.exec(content)?.[1]?.toLowerCase();
    if (marker === 'down') {
      problems.push(`${file}: migrations are forward-only, remove the down section`);
    } else if (marker === 'up') {
      problems.push(`${file}: remove the up marker, the whole file is the migration`);
    }
    problems.push(...statementProblems(file, content));
  }
  if (problems.length > 0) {
    throw new Error(`Invalid migrations in ${directory}:\n${problems.join('\n')}`);
  }
}

interface SessionIdentity {
  readonly session_user: string;
  readonly current_user: string;
  readonly database: string;
  readonly superuser: boolean;
  readonly bypassrls: boolean;
  readonly member_of_roles: boolean;
}

function assertMigratorSession(identity: SessionIdentity | undefined, service: string): void {
  const expected = `${service}_migrator`;
  if (identity === undefined) throw new MigrationRoleError('Could not read the session identity.');
  if (identity.session_user !== expected || identity.current_user !== expected) {
    throw new MigrationRoleError(
      `Migrations must run as ${expected}, but the connection is ${identity.session_user} (current role ${identity.current_user}).`,
    );
  }
  if (identity.superuser) {
    throw new MigrationRoleError(`Migrations must not run as a superuser (${expected}).`);
  }
  if (identity.bypassrls || identity.member_of_roles) {
    throw new MigrationRoleError(
      `${expected} must not bypass row-level security or be a member of other roles.`,
    );
  }
  if (!isServiceDatabase(service, identity.database)) {
    throw new MigrationRoleError(
      `Migrations of ${service} must run in the database ${service} or one of its silo databases, not ${identity.database}.`,
    );
  }
}

/**
 * Applies the service's pending migrations forward, each in its own transaction, under an advisory
 * lock. Refuses to run unless the session is `<service>_migrator` (login and current role), not a
 * superuser, in the database `<service>` or a silo database of it: objects must be owned by the migrator so that the default
 * privileges for the app role apply. Returns the names of the applied migrations.
 */
export async function runMigrations(options: RunMigrationsOptions): Promise<string[]> {
  if (!SERVICE_NAME.test(options.service))
    throw new Error(`Invalid service name ${options.service}`);
  assertSqlMigrations(options.directory);

  const log = options.logger.child({ component: 'migrations', service: options.service });
  const client = new pg.Client({
    connectionString: options.connectionString,
    application_name: `${options.service}-migrations`,
    connectionTimeoutMillis: 10_000,
  });
  client.on('error', (error) => {
    log.error({ err: error }, 'migration connection failed');
  });
  await client.connect();
  try {
    const { rows } = await client.query<SessionIdentity>(
      `SELECT session_user AS session_user, current_user AS current_user,
              current_database() AS database, r.rolsuper AS superuser,
              r.rolbypassrls AS bypassrls,
              EXISTS (SELECT FROM pg_auth_members m WHERE m.member = r.oid) AS member_of_roles
         FROM pg_roles r WHERE r.rolname = current_user`,
    );
    assertMigratorSession(rows[0], options.service);
    for (const statement of MIGRATION_SESSION) await client.query(statement);

    const applied = await runner({
      dbClient: client,
      dir: options.directory,
      direction: 'up',
      schema: 'public',
      migrationsSchema: MIGRATIONS_SCHEMA,
      createMigrationsSchema: true,
      migrationsTable: MIGRATIONS_TABLE,
      checkOrder: true,
      singleTransaction: false,
      // A second runner fails at once instead of waiting; migrations run as one deploy step.
      advisoryLockMode: 'fail',
      // The runner logs every SQL statement at info; keep that out of normal service logs.
      logger: {
        debug: (message) => {
          log.debug(message);
        },
        info: (message) => {
          log.debug(message);
        },
        warn: (message) => {
          log.warn(message);
        },
        error: (message) => {
          log.error(message);
        },
      },
    });
    const names = applied.map((migration) => migration.name);
    log.info({ applied: names }, 'migrations applied');
    return names;
  } finally {
    // Required: after a failed migration node-pg-migrate leaves the transaction open and cannot
    // release its advisory lock. ROLLBACK and closing the connection end both.
    try {
      await client.query('ROLLBACK');
    } catch {
      // Nothing to roll back, or the connection is gone; closing below still releases the lock.
    }
    try {
      await client.end();
    } catch (error) {
      log.warn({ err: error }, 'closing the migration connection failed');
    }
  }
}
