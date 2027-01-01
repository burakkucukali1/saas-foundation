// Checks that audit_records is still append-only for the role the service runs as (docs/adr/0020).
// The migrations revoke the app role's UPDATE, DELETE and TRUNCATE, add triggers and a CHECK; the
// owner (any later migration) could undo each. Like the row-level security check of @workspace/db,
// the service refuses to start, and is not ready, while a safeguard is gone or changed.
import { databaseUnavailable } from '@workspace/db';
import type { Logger } from '@workspace/logger';
import type pg from 'pg';

const TABLE = 'public.audit_records';

/** Privileges the app role must not hold on the table, nor on any of its columns. */
const REFUSED_PRIVILEGES = ['UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] as const;
/** The ones that can also be granted per column. */
const COLUMN_PRIVILEGES = ['UPDATE', 'REFERENCES'] as const;

/**
 * Each trigger as PostgreSQL prints it (pg_get_triggerdef), and the md5 of its function's body
 * without carriage returns, so that a checkout with CRLF line endings migrates to the same hash. A
 * migration that changes a trigger or its function must change these too, which a reviewer sees.
 * Function names print unqualified while `public` is on the role's search_path; a copy that changes
 * it gets qualified names and refuses to start, which is the safe side.
 */
const REQUIRED_TRIGGERS = {
  audit_records_append_only: {
    definition:
      'CREATE TRIGGER audit_records_append_only BEFORE DELETE OR UPDATE ON public.audit_records FOR EACH ROW EXECUTE FUNCTION audit_records_refuse_change()',
    body: 'dea43f61ffc86fbf266d6b73cc53b3ef',
  },
  audit_records_no_truncate: {
    definition:
      'CREATE TRIGGER audit_records_no_truncate BEFORE TRUNCATE ON public.audit_records FOR EACH STATEMENT EXECUTE FUNCTION audit_records_refuse_change()',
    body: 'dea43f61ffc86fbf266d6b73cc53b3ef',
  },
  audit_records_stamp: {
    definition:
      'CREATE TRIGGER audit_records_stamp BEFORE INSERT ON public.audit_records FOR EACH ROW EXECUTE FUNCTION audit_records_stamp()',
    body: '1c1de6ff60d7743c4c8a272186ae1336',
  },
} as const;

/**
 * The CHECKs that keep times to the millisecond: the recording time also without the stamp trigger,
 * and the event's time because the cursor of the pages carries no more (docs/adr/0063).
 */
const REQUIRED_CHECKS = {
  audit_records_recorded_ms:
    "CHECK ((recorded_at = date_trunc('milliseconds'::text, recorded_at)))",
  audit_records_occurred_ms:
    "CHECK ((occurred_at = date_trunc('milliseconds'::text, occurred_at)))",
} as const;

/** What breaks append-only for the current role; empty when it holds. */
export async function appendOnlyProblems(pool: Pick<pg.Pool, 'query'>): Promise<string[]> {
  const problems: string[] = [];
  const { rows: privileges } = await pool.query<{ privilege: string; held: boolean }>(
    `SELECT privilege, has_table_privilege(current_user, $1, privilege) AS held
       FROM unnest($2::text[]) AS privilege
     UNION ALL
     SELECT privilege || ' a column of', has_any_column_privilege(current_user, $1, privilege)
       FROM unnest($3::text[]) AS privilege`,
    [TABLE, REFUSED_PRIVILEGES, COLUMN_PRIVILEGES],
  );
  for (const { privilege, held } of privileges) {
    if (held) problems.push(`the role may ${privilege} audit_records`);
  }

  const { rows: triggers } = await pool.query<{
    name: string;
    definition: string;
    enabled: boolean;
    body: string;
  }>(
    `SELECT t.tgname AS name, pg_get_triggerdef(t.oid) AS definition,
            t.tgenabled IN ('O', 'A') AS enabled, md5(replace(p.prosrc, E'\\r', '')) AS body
       FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE t.tgrelid = $1::regclass AND NOT t.tgisinternal`,
    [TABLE],
  );
  // Any other trigger could undo what the required ones do (a later BEFORE INSERT resetting the time).
  for (const { name } of triggers) {
    if (!Object.hasOwn(REQUIRED_TRIGGERS, name)) problems.push(`trigger ${name} is not expected`);
  }
  for (const [name, expected] of Object.entries(REQUIRED_TRIGGERS)) {
    const found = triggers.find((trigger) => trigger.name === name);
    if (found === undefined) problems.push(`trigger ${name} is missing`);
    else if (!found.enabled) problems.push(`trigger ${name} is disabled`);
    else if (found.definition !== expected.definition) problems.push(`trigger ${name} was changed`);
    else if (found.body !== expected.body)
      problems.push(`the function of trigger ${name} was changed`);
  }

  // session_replication_role = replica would skip the triggers for the session that sets it.
  const { rows: replication } = await pool.query<{ held: boolean }>(
    "SELECT has_parameter_privilege(current_user, 'session_replication_role', 'SET') AS held",
  );
  if (replication[0]?.held === true) problems.push('the role may set session_replication_role');

  const { rows: checks } = await pool.query<{
    name: string;
    definition: string;
    validated: boolean;
  }>(
    `SELECT conname AS name, pg_get_constraintdef(oid) AS definition, convalidated AS validated
       FROM pg_constraint WHERE conrelid = $1::regclass AND conname = ANY($2::text[])`,
    [TABLE, Object.keys(REQUIRED_CHECKS)],
  );
  for (const [name, definition] of Object.entries(REQUIRED_CHECKS)) {
    const found = checks.find((check) => check.name === name);
    if (found?.definition !== definition || !found.validated) {
      problems.push(`constraint ${name} is missing or changed`);
    }
  }
  return problems;
}

/** Readiness check: fails while append-only does not hold. */
export function appendOnlyReadiness(pool: Pick<pg.Pool, 'query'>): () => Promise<void> {
  return async () => {
    const problems = await appendOnlyProblems(pool);
    if (problems.length > 0) {
      throw new Error(`Audit records are not append-only: ${problems.join('; ')}`);
    }
  };
}

/**
 * Checks append-only before the service starts. False, after logging, when it does not hold or
 * cannot be checked: the caller must not start. Only when the database cannot be reached does it
 * warn and return true; the readiness check then keeps the service out of traffic until it passes.
 */
export async function appendOnlyHoldsAtStartup(
  pool: Pick<pg.Pool, 'query'>,
  logger: Pick<Logger, 'warn' | 'error'>,
): Promise<boolean> {
  let problems: string[];
  try {
    problems = await appendOnlyProblems(pool);
  } catch (error) {
    if (databaseUnavailable(error)) {
      logger.warn({ err: error }, 'append-only not checked at startup: database unavailable');
      return true;
    }
    logger.error({ err: error }, 'append-only could not be checked; refusing to start');
    return false;
  }
  if (problems.length > 0) {
    logger.error({ problems }, 'audit records are not append-only; refusing to start');
    return false;
  }
  return true;
}
