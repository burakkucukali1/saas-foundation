import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  createPool,
  rowSecurityProblems,
  runMigrations,
  withTenantTransaction,
} from '@workspace/db';
import { createLogger } from '@workspace/logger';
import { startTestPostgres, type TestPostgres } from '@workspace/testing';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditUseCases, type AppendOutcome, type ReceivedFact } from '../src/application/audit.ts';
import { SERVICE_NAME } from '../src/config.ts';
import { appendOnlyProblems, appendOnlyReadiness } from '../src/infrastructure/append-only.ts';
import {
  FIRST_PAGE_SQL,
  NEXT_PAGE_SQL,
  postgresAuditAppender,
  postgresAuditReader,
} from '../src/infrastructure/postgres-audit-records.ts';

// The PostgreSQL adapters against a real database, migrated by the service's own migrations and used
// through the app role, as in production. The table is append-only, for the migrator too, so no test
// empties it: each test uses tenants of its own (fictional, random ids).

const logger = createLogger({ name: 'audit-it', level: 'silent' });
let postgres: TestPostgres | undefined;
let appPool: pg.Pool | undefined;
let migratorPool: pg.Pool | undefined;

function app(): pg.Pool {
  if (appPool === undefined) throw new Error('no app pool');
  return appPool;
}

function migrator(): pg.Pool {
  if (migratorPool === undefined) throw new Error('no migrator pool');
  return migratorPool;
}

beforeAll(async () => {
  postgres = await startTestPostgres({ extraServices: [SERVICE_NAME] });
  const migratorUrl = postgres.connectionString(`${SERVICE_NAME}_migrator`, SERVICE_NAME);
  await runMigrations({
    service: SERVICE_NAME,
    connectionString: migratorUrl,
    directory: path.join(import.meta.dirname, '..', 'migrations'),
    logger,
  });
  migratorPool = createPool({ connectionString: migratorUrl, applicationName: 'it', logger });
  appPool = createPool({
    connectionString: postgres.connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
    applicationName: 'audit-it',
    logger,
  });
});

afterAll(async () => {
  await appPool?.end();
  await migratorPool?.end();
  await postgres?.stop();
});

const audit = () => auditUseCases({ reader: postgresAuditReader(app()) });

function fact(overrides: Partial<ReceivedFact> = {}): ReceivedFact {
  return {
    id: randomUUID(),
    type: 'tenancy.member.added.v1',
    subject: 'user-a',
    correlationId: 'req-it-1',
    occurredAt: new Date('2026-12-15T09:00:00.000Z'),
    payload: { subject: 'user-a', version: 1, systemRole: 'owner' },
    ...overrides,
  };
}

/** Records as the consumer does: in one tenant transaction. */
function record(tenantId: string, received: ReceivedFact): Promise<AppendOutcome> {
  return withTenantTransaction(app(), tenantId, (client) =>
    audit().record(postgresAuditAppender(client, tenantId), received),
  );
}

/** Runs `sql` in a tenant transaction as `pool`'s role and returns the error it fails with. */
async function failure(
  pool: pg.Pool,
  tenantId: string,
  sql: string,
  values: unknown[] = [],
): Promise<unknown> {
  return withTenantTransaction(pool, tenantId, (client) => client.query(sql, values)).then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe('the audit records table', () => {
  it('is under row-level security that the app role cannot bypass', async () => {
    expect(await rowSecurityProblems(app())).toEqual([]);
    const [a, b] = [randomUUID(), randomUUID()];
    await record(a, fact());
    expect((await audit().listRecords(a, {})).records).toHaveLength(1);
    expect((await audit().listRecords(b, {})).records).toEqual([]);
    // Not even a query without a tenant filter sees another tenant's records.
    const { rows } = await withTenantTransaction(app(), b, (client) =>
      client.query('SELECT event_id FROM audit_records'),
    );
    expect(rows).toEqual([]);
  });

  it('refuses a record of another tenant than the transaction’s', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    const error = await withTenantTransaction(app(), a, (client) =>
      postgresAuditAppender(client, b).append(fact()),
    ).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({
      message: expect.stringContaining('row-level security') as unknown,
    });
  });

  it('lets the app role neither change nor remove a record (privileges)', async () => {
    const tenant = randomUUID();
    await record(tenant, fact());
    for (const sql of [
      "UPDATE audit_records SET subject = 'user-forged'",
      'DELETE FROM audit_records',
      'TRUNCATE audit_records',
    ]) {
      // The privilege check, before any trigger runs.
      expect(await failure(app(), tenant, sql)).toMatchObject({
        code: '42501',
        message: 'permission denied for table audit_records',
      });
    }
    expect((await audit().listRecords(tenant, {})).records).toHaveLength(1);
  });

  it('lets not even the owner change or remove a record (triggers)', async () => {
    const tenant = randomUUID();
    await record(tenant, fact());
    for (const [sql, operation] of [
      ["UPDATE audit_records SET subject = 'user-forged'", 'UPDATE'],
      ['DELETE FROM audit_records', 'DELETE'],
      ['TRUNCATE audit_records', 'TRUNCATE'],
    ] as const) {
      expect(await failure(migrator(), tenant, sql)).toMatchObject({
        code: '42501',
        message: `audit records are append-only (${operation} refused)`,
      });
    }
    const [kept] = (await audit().listRecords(tenant, {})).records;
    expect(kept?.subject).toBe('user-a');
  });
});

describe('recording and reading', () => {
  it('stores a fact as it was received, with the time it was recorded', async () => {
    const tenant = randomUUID();
    const received = fact({ correlationId: 'req-it-stored' });
    const before = Date.now();
    expect(await record(tenant, received)).toBe('recorded');
    const [stored] = (await audit().listRecords(tenant, {})).records;
    expect(stored).toEqual({
      ...received,
      recordedAt: expect.any(Date) as unknown,
    });
    expect(stored?.recordedAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it('keeps a fact without a subject without one', async () => {
    const tenant = randomUUID();
    await record(
      tenant,
      fact({
        type: 'access.role.changed.v1',
        subject: undefined,
        payload: { roleId: randomUUID() },
      }),
    );
    expect((await audit().listRecords(tenant, {})).records[0]?.subject).toBeUndefined();
  });

  it('records a redelivered event once', async () => {
    const tenant = randomUUID();
    const received = fact();
    expect(await record(tenant, received)).toBe('recorded');
    expect(await record(tenant, received)).toBe('duplicate');
    expect((await audit().listRecords(tenant, {})).records).toHaveLength(1);
  });

  it('tells an event apart whose id another event has taken, and keeps the first', async () => {
    const tenant = randomUUID();
    const first = fact();
    await record(tenant, first);
    expect(await record(tenant, { ...first, type: 'access.membership.applied.v1' })).toBe(
      'id-taken',
    );
    const { records } = await audit().listRecords(tenant, {});
    expect(records.map(({ type }) => type)).toEqual([first.type]);
  });

  it('records the same event id once per tenant, in each tenant it arrives in', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    const received = fact();
    expect(await record(a, received)).toBe('recorded');
    expect(await record(b, received)).toBe('recorded');
    expect((await audit().listRecords(a, {})).records).toHaveLength(1);
    expect((await audit().listRecords(b, {})).records).toHaveLength(1);
  });

  it.each([
    ['backdated', '2001-01-01T00:00:00.123456Z'],
    ['dated ahead', '2999-01-01T00:00:00.000Z'],
  ])('sets the recording time itself, also when an insert gives one %s', async (_case, given) => {
    const tenant = randomUUID();
    const before = Date.now();
    await withTenantTransaction(app(), tenant, (client) =>
      client.query(
        `INSERT INTO audit_records
           (tenant_id, event_id, event_type, correlation_id, occurred_at, payload, recorded_at)
         VALUES ($1, $2, 'access.role.changed.v1', 'req-dated', '2026-12-15T09:00:00Z', '{}', $3)`,
        [tenant, randomUUID(), given],
      ),
    );
    const after = Date.now();
    const { rows } = await withTenantTransaction(app(), tenant, (client) =>
      client.query<{ recorded_at: Date; truncated: boolean }>(
        `SELECT recorded_at, recorded_at = date_trunc('milliseconds', recorded_at) AS truncated
           FROM audit_records`,
      ),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.truncated).toBe(true);
    // Within the call, give or take the clocks of the container and this machine.
    expect(rows[0]?.recorded_at.getTime()).toBeGreaterThanOrEqual(before - 5000);
    expect(rows[0]?.recorded_at.getTime()).toBeLessThanOrEqual(after + 5000);
  });

  // Tests in one file run one after another, so changing the table's triggers here is safe.
  it('refuses a recording time finer than milliseconds, also without the stamp trigger', async () => {
    const tenant = randomUUID();
    await migrator().query('ALTER TABLE audit_records DISABLE TRIGGER audit_records_stamp');
    try {
      const error = await failure(
        migrator(),
        tenant,
        `INSERT INTO audit_records
           (tenant_id, event_id, event_type, correlation_id, occurred_at, payload, recorded_at)
         VALUES ($1, $2, 'access.role.changed.v1', 'req-fine', '2026-12-15T09:00:00Z', '{}',
                 '2026-12-15T10:00:00.000001Z')`,
        [tenant, randomUUID()],
      );
      expect(error).toMatchObject({ code: '23514', constraint: 'audit_records_recorded_ms' });
    } finally {
      await migrator().query('ALTER TABLE audit_records ENABLE TRIGGER audit_records_stamp');
    }
  });

  it('refuses an event time finer than milliseconds, which a cursor could not carry', async () => {
    const error = await failure(
      app(),
      randomUUID(),
      `INSERT INTO audit_records
         (tenant_id, event_id, event_type, correlation_id, occurred_at, payload)
       VALUES (current_setting('app.tenant_id')::uuid, $1, 'access.role.changed.v1', 'req-fine',
               '2026-12-15T09:00:00.000001Z', '{}')`,
      [randomUUID()],
    );
    expect(error).toMatchObject({ code: '23514', constraint: 'audit_records_occurred_ms' });
  });

  // The broker hands the service several events at once, so either of two may be recorded first.
  describe.each([
    ['the earlier one first', false],
    ['the later one first', true],
  ])('two events recorded with %s', (_case, laterFirst) => {
    const LOW = '00000000-0000-4000-8000-00000000000a';
    const HIGH = '00000000-0000-4000-8000-00000000000b';
    const TIME = '2026-12-15T09:00:00.000Z';

    it.each([
      // The id is against the time, so that only the time can put them in order.
      ['a millisecond apart', { id: HIGH, at: TIME }, { id: LOW, at: '2026-12-15T09:00:00.001Z' }],
      ['in the same millisecond', { id: LOW, at: TIME }, { id: HIGH, at: TIME }],
    ])('come back in the order they happened in, %s', async (_apart, earlier, later) => {
      const tenant = randomUUID();
      for (const { id, at } of laterFirst ? [later, earlier] : [earlier, later]) {
        await record(tenant, fact({ id, occurredAt: new Date(at) }));
      }
      const all = await audit().listRecords(tenant, {});
      expect(all.records.map((each) => each.id)).toEqual([later.id, earlier.id]);
      // The same across a page boundary between the two.
      const first = await audit().listRecords(tenant, { limit: 1 });
      const second = await audit().listRecords(tenant, {
        limit: 1,
        ...(first.next && { before: first.next }),
      });
      expect([...first.records, ...second.records].map((each) => each.id)).toEqual([
        later.id,
        earlier.id,
      ]);
      expect(second.next).toBeUndefined();
    });
  });

  it('pages newest first, also across a page boundary inside records of one millisecond', async () => {
    const tenant = randomUUID();
    // The five events share a time, so only the event id orders them; one more happened later, and
    // one before, though it is recorded last.
    const tied = Array.from({ length: 5 }, () => randomUUID());
    await withTenantTransaction(app(), tenant, (client) =>
      client.query(
        `INSERT INTO audit_records (tenant_id, event_id, event_type, correlation_id, occurred_at, payload)
         SELECT $1, id, 'access.role.changed.v1', 'req-tied', '2026-12-15T08:00:00Z', '{}' FROM unnest($2::uuid[]) AS id`,
        [tenant, tied],
      ),
    );
    const [later, before] = [fact(), fact({ occurredAt: new Date('2026-12-15T07:00:00.000Z') })];
    await record(tenant, later);
    await record(tenant, before);
    const reference = [later.id, ...tied.sort().reverse(), before.id];

    // Pages of two cut the five tied records apart at least twice.
    const seen: string[] = [];
    let position;
    for (let pages = 0; pages < 10; pages += 1) {
      const page = await audit().listRecords(tenant, {
        limit: 2,
        ...(position && { before: position }),
      });
      seen.push(...page.records.map((r) => r.id));
      if (page.next === undefined) break;
      position = page.next;
    }
    expect(seen).toEqual(reference);
    expect(seen).toHaveLength(7);
  });

  it('reads pages through the index, with the cursor as an index condition', async () => {
    const tenant = randomUUID();
    await record(tenant, fact());
    const plans = await withTenantTransaction(app(), tenant, async (client) => {
      // A tiny table is cheapest to scan or sort; with those off, only a plan the index can serve
      // in order without a sort remains possible, and the test shows that it exists.
      await client.query('SET LOCAL enable_seqscan = off');
      await client.query('SET LOCAL enable_bitmapscan = off');
      await client.query('SET LOCAL enable_sort = off');
      const explain = (sql: string, values: unknown[]) =>
        client
          .query<{ 'QUERY PLAN': unknown }>(`EXPLAIN (FORMAT JSON) ${sql}`, values)
          .then(({ rows }) => JSON.stringify(rows[0]?.['QUERY PLAN']));
      return Promise.all([
        explain(FIRST_PAGE_SQL, [tenant, 2]),
        explain(NEXT_PAGE_SQL, [tenant, new Date(), randomUUID(), 2]),
      ]);
    });
    for (const plan of plans) {
      expect(plan).toContain('"Index Name":"audit_records_occurred_idx"');
      expect(plan).not.toMatch(/"Node Type":"(Incremental )?Sort"/);
    }
    expect(plans[1]).toMatch(/"Index Cond":"[^"]*ROW\(occurred_at, event_id\) < ROW\(/);
  });
});

describe('the append-only check', () => {
  it('finds nothing wrong after the migrations', async () => {
    expect(await appendOnlyProblems(app())).toEqual([]);
  });

  /** Runs `change` as the migrator, expects the check to report `problems`, then runs `restore`. */
  async function reports(change: string, restore: string, problems: string[]): Promise<void> {
    await migrator().query(change);
    try {
      expect(await appendOnlyProblems(app())).toEqual(problems);
      await expect(appendOnlyReadiness(app())()).rejects.toThrow(/not append-only/);
    } finally {
      await migrator().query(restore);
    }
    expect(await appendOnlyProblems(app())).toEqual([]);
  }

  it('finds a disabled trigger', async () => {
    await reports(
      'ALTER TABLE audit_records DISABLE TRIGGER audit_records_append_only',
      'ALTER TABLE audit_records ENABLE TRIGGER audit_records_append_only',
      ['trigger audit_records_append_only is disabled'],
    );
  });

  it('finds a privilege granted back, on the table or on a column', async () => {
    await reports(
      'GRANT UPDATE, TRUNCATE ON audit_records TO audit_app',
      'REVOKE UPDATE, TRUNCATE ON audit_records FROM audit_app',
      [
        'the role may UPDATE audit_records',
        'the role may TRUNCATE audit_records',
        // A table privilege covers every column too.
        'the role may UPDATE a column of audit_records',
      ],
    );
    await reports(
      'GRANT UPDATE (subject) ON audit_records TO audit_app',
      'REVOKE UPDATE (subject) ON audit_records FROM audit_app',
      ['the role may UPDATE a column of audit_records'],
    );
  });

  it('finds a trigger made again for fewer operations', async () => {
    await reports(
      `DROP TRIGGER audit_records_append_only ON audit_records;
       CREATE TRIGGER audit_records_append_only BEFORE UPDATE ON audit_records
         FOR EACH ROW EXECUTE FUNCTION audit_records_refuse_change()`,
      `DROP TRIGGER audit_records_append_only ON audit_records;
       CREATE TRIGGER audit_records_append_only BEFORE UPDATE OR DELETE ON audit_records
         FOR EACH ROW EXECUTE FUNCTION audit_records_refuse_change()`,
      ['trigger audit_records_append_only was changed'],
    );
  });

  it('finds a trigger function made harmless', async () => {
    const { rows } = await migrator().query<{ definition: string }>(
      "SELECT pg_get_functiondef('audit_records_refuse_change'::regproc) AS definition",
    );
    const original = rows[0]?.definition;
    if (original === undefined) throw new Error('no trigger function');
    await reports(
      `CREATE OR REPLACE FUNCTION audit_records_refuse_change() RETURNS trigger
         LANGUAGE plpgsql AS $$ BEGIN RETURN OLD; END $$`,
      original,
      [
        'the function of trigger audit_records_append_only was changed',
        'the function of trigger audit_records_no_truncate was changed',
      ],
    );
  });

  it('finds a trigger it does not expect', async () => {
    await reports(
      `CREATE TRIGGER audit_records_zz_restamp BEFORE INSERT ON audit_records
         FOR EACH ROW EXECUTE FUNCTION audit_records_stamp()`,
      'DROP TRIGGER audit_records_zz_restamp ON audit_records',
      ['trigger audit_records_zz_restamp is not expected'],
    );
  });

  it.each([
    ['recorded_at', 'audit_records_recorded_ms'],
    ['occurred_at', 'audit_records_occurred_ms'],
  ])('finds the millisecond check of %s dropped', async (column, name) => {
    await reports(
      `ALTER TABLE audit_records DROP CONSTRAINT ${name}`,
      `ALTER TABLE audit_records ADD CONSTRAINT ${name}
         CHECK (${column} = date_trunc('milliseconds', ${column}))`,
      [`constraint ${name} is missing or changed`],
    );
  });
});
