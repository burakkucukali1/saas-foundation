import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { TENANCY_EVENTS } from '@workspace/contracts';
import {
  createPool,
  runMigrations,
  withSettingsTransaction,
  withTenantTransaction,
} from '@workspace/db';
import { createLogger } from '@workspace/logger';
import {
  connectBroker,
  EVENTS_EXCHANGE,
  OUTBOX_RELAY_SETTING,
  startConsumer,
  type Consumer,
} from '@workspace/messaging';
import {
  startTestPostgres,
  startTestRabbitMq,
  type TestPostgres,
  type TestRabbitMq,
} from '@workspace/testing';
import { connect } from 'amqplib';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { membershipUseCases } from '../src/application/memberships.ts';
import { contractsCatalog } from '../src/catalog.ts';
import { SERVICE_NAME } from '../src/config.ts';
import { postgresAccessStore } from '../src/infrastructure/postgres-access-store.ts';
import { postgresMembershipWriter } from '../src/infrastructure/postgres-membership-writer.ts';
import {
  MEMBERSHIP_CONSUMER,
  membershipHandlers,
} from '../src/presentation/messaging/membership-handlers.ts';

// The access service's side of provisioning (docs/adr/0015) against a real database and broker:
// tenancy's membership events give and take away roles, once each, and are answered.

const logger = createLogger({ name: 'access-memberships-it', level: 'silent' });
const TENANT = '8d8d8d8d-0000-4000-8000-00000000008d';
const OTHER_TENANT = '9e9e9e9e-0000-4000-8000-00000000009e';
const OWNER = 'user-ada';

let postgres: TestPostgres;
let rabbitmq: TestRabbitMq;
let pool: pg.Pool;
let consumer: Consumer;

beforeAll(async () => {
  [postgres, rabbitmq] = await Promise.all([startTestPostgres(), startTestRabbitMq()]);
  await runMigrations({
    service: SERVICE_NAME,
    connectionString: postgres.connectionString(`${SERVICE_NAME}_migrator`, SERVICE_NAME),
    directory: path.join(import.meta.dirname, '..', 'migrations'),
    logger,
  });
  pool = createPool({
    connectionString: postgres.connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
    applicationName: 'access-memberships-it',
    logger,
  });
  consumer = startConsumer({
    pool,
    service: SERVICE_NAME,
    name: MEMBERSHIP_CONSUMER,
    broker: { url: rabbitmq.url(SERVICE_NAME) },
    logger,
    retryDelayMs: 200,
    handlers: membershipHandlers(
      membershipUseCases({
        catalog: contractsCatalog,
        clock: () => new Date(),
        newId: randomUUID,
      }),
      postgresMembershipWriter,
    ),
  });
  await consumer.ready;
});

afterAll(async () => {
  await consumer.stop();
  await pool.end();
  await Promise.all([postgres.stop(), rabbitmq.stop()]);
});

interface OutboxRow {
  tenant_id: string;
  type: string;
  payload: Record<string, unknown>;
}

async function publishAs(
  user: string,
  type: string,
  tenantId: string,
  payload: unknown,
  id: string = randomUUID(),
): Promise<string> {
  const broker = await connectBroker({ url: rabbitmq.url(user) });
  try {
    const envelope = {
      id,
      type,
      tenantId,
      correlationId: 'provision-it',
      occurredAt: new Date().toISOString(),
      payload,
    };
    await broker.publish(EVENTS_EXCHANGE, type, Buffer.from(JSON.stringify(envelope)), {
      persistent: true,
      messageId: id,
      userId: user,
      contentType: 'application/json',
    });
  } finally {
    await broker.close();
  }
  return id;
}

function assignments(tenantId: string): Promise<{ subject: string; system_role: string | null }[]> {
  return withTenantTransaction(pool, tenantId, async (client) => {
    const { rows } = await client.query<{ subject: string; system_role: string | null }>(
      'SELECT subject, system_role FROM assignments WHERE scope_type IS NULL ORDER BY subject',
    );
    return rows;
  });
}

function outbox(tenantId: string): Promise<OutboxRow[]> {
  return withSettingsTransaction(pool, { [OUTBOX_RELAY_SETTING]: 'on' }, async (client) => {
    const { rows } = await client.query<OutboxRow>(
      'SELECT tenant_id, type, payload FROM outbox WHERE tenant_id = $1 ORDER BY occurred_at, type',
      [tenantId],
    );
    return rows;
  });
}

const answers = (rows: OutboxRow[]): OutboxRow[] =>
  rows.filter((row) => row.type === 'access.membership.applied.v1');
const changes = (rows: OutboxRow[]): OutboxRow[] =>
  rows.filter((row) => row.type === 'access.assignments.changed.v1');

async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() - started > 15_000) return value;
    await sleep(100);
  }
}

/** Gives OWNER the owner role in the tenant and waits until it is there. */
async function giveOwner(tenantId: string, version: number): Promise<string> {
  const id = await publishAs('tenancy', TENANCY_EVENTS.memberAdded, tenantId, {
    subject: OWNER,
    version,
    systemRole: 'owner',
  });
  await eventually(
    () => outbox(tenantId),
    (rows) => answers(rows).some((row) => row.payload['requestId'] === id),
  );
  return id;
}

async function addRole(
  tenantId: string,
  name: string,
  permissions: readonly string[],
): Promise<string> {
  const id = randomUUID();
  await withTenantTransaction(pool, tenantId, (client) =>
    client.query(
      `INSERT INTO roles (tenant_id, id, name, permissions, created_at)
       VALUES ($1, $2, $3, $4, now())`,
      [tenantId, id, name, permissions],
    ),
  );
  return id;
}

/** The subject's roles: the key of a system role, the id of one of the tenant's own. */
function rolesOf(tenantId: string, subject: string): Promise<string[]> {
  return withTenantTransaction(pool, tenantId, async (client) => {
    const { rows } = await client.query<{ role: string }>(
      `SELECT coalesce(system_role, role_id::text) AS role FROM assignments
       WHERE tenant_id = $1 AND subject = $2`,
      [tenantId, subject],
    );
    return rows.map((row) => row.role);
  });
}

type OfferedRole = { kind: 'system'; key: string } | { kind: 'tenant'; roleId: string };

/** Publishes that the subject joined through an invitation that offers a role; the event's id. */
function offer(
  tenantId: string,
  subject: string,
  grantedBy: string,
  role: OfferedRole,
): Promise<string> {
  return publishAs('tenancy', TENANCY_EVENTS.memberAdded, tenantId, {
    subject,
    version: 1,
    grant: { role, grantedBy },
  });
}

async function answered(tenantId: string, id: string): Promise<void> {
  const rows = await eventually(
    () => outbox(tenantId),
    (all) => answers(all).some((row) => row.payload['requestId'] === id),
  );
  expect(answers(rows).map((row) => row.payload['requestId'])).toContain(id);
}

async function join(...offered: Parameters<typeof offer>): Promise<void> {
  await answered(offered[0], await offer(...offered));
}

describe('the tenancy membership consumer', () => {
  it('gives the owner role once, and answers each new request but not a redelivery', async () => {
    const tenant = randomUUID();
    const id = await giveOwner(tenant, 1);
    expect(await assignments(tenant)).toEqual([{ subject: OWNER, system_role: 'owner' }]);
    expect(answers(await outbox(tenant))).toEqual([
      {
        tenant_id: tenant,
        type: 'access.membership.applied.v1',
        payload: { subject: OWNER, requestId: id },
      },
    ]);

    // The same event again (a redelivery) is skipped by the inbox; a new request for the same
    // member, with a newer version, is answered without a second assignment.
    await publishAs(
      'tenancy',
      TENANCY_EVENTS.memberAdded,
      tenant,
      { subject: OWNER, version: 1, systemRole: 'owner' },
      id,
    );
    const second = await giveOwner(tenant, 2);
    const rows = await outbox(tenant);
    expect(answers(rows).map((row) => row.payload['requestId'])).toEqual([id, second]);
    // One per request: each is a newer word on the membership.
    expect(changes(rows)).toHaveLength(2);
    expect(await assignments(tenant)).toHaveLength(1);
  });

  it('gives the role an invitation offered, unless whoever offered it may not give it', async () => {
    const tenant = randomUUID();
    await giveOwner(tenant, 1);
    const roleId = await addRole(tenant, 'readers', ['access.roles.read']);

    await join(tenant, 'user-bo', OWNER, { kind: 'tenant', roleId });
    expect(await rolesOf(tenant, 'user-bo')).toEqual([roleId]);
    // Bo holds the role now, but not the right to give it; the third one's role does not exist.
    await join(tenant, 'user-cy', 'user-bo', { kind: 'tenant', roleId });
    expect(await rolesOf(tenant, 'user-cy')).toEqual([]);
    await join(tenant, 'user-di', OWNER, { kind: 'tenant', roleId: randomUUID() });
    expect(await rolesOf(tenant, 'user-di')).toEqual([]);
    // The owner role comes with no invitation, whoever offers it (docs/adr/0057).
    await join(tenant, 'user-ed', 'user-bo', { kind: 'system', key: 'owner' });
    await join(tenant, 'user-fay', OWNER, { kind: 'system', key: 'owner' });
    expect(await rolesOf(tenant, 'user-ed')).toEqual([]);
    expect(await rolesOf(tenant, 'user-fay')).toEqual([]);
  });

  it('gives no role of another tenant, nor one offered by an owner of another tenant only', async () => {
    const [tenant, other] = [randomUUID(), randomUUID()];
    await giveOwner(tenant, 1);
    const roleId = await addRole(other, 'readers', ['access.roles.read']);
    await join(tenant, 'user-bo', OWNER, { kind: 'tenant', roleId });
    expect(await rolesOf(tenant, 'user-bo')).toEqual([]);
    // OWNER owns `tenant`, not `other`.
    await join(other, 'user-cy', OWNER, { kind: 'tenant', roleId });
    expect(await rolesOf(other, 'user-cy')).toEqual([]);
  });

  it('waits for an edit of the offered role under way, and judges the role as edited', async () => {
    const tenant = randomUUID();
    await giveOwner(tenant, 1);
    const givers = await addRole(tenant, 'givers', [
      'access.assignments.manage',
      'access.roles.read',
    ]);
    const roleId = await addRole(tenant, 'readers', ['access.roles.read']);
    await join(tenant, 'user-gil', OWNER, { kind: 'tenant', roleId: givers });
    const id = await withTenantTransaction(pool, tenant, async (editor) => {
      await editor.query('UPDATE roles SET permissions = $3 WHERE tenant_id = $1 AND id = $2', [
        tenant,
        roleId,
        ['access.roles.read', 'access.roles.manage'],
      ]);
      const sent = await offer(tenant, 'user-hal', 'user-gil', { kind: 'tenant', roleId });
      const waiting = await eventually(
        async () => {
          const { rows } = await pool.query<{ waiting: number }>(
            `SELECT count(*)::int AS waiting FROM pg_stat_activity
             WHERE usename = current_user AND wait_event_type = 'Lock'`,
          );
          return rows[0]?.waiting ?? 0;
        },
        (count) => count > 0,
      );
      expect(waiting).toBe(1);
      return sent;
    });
    await answered(tenant, id);
    // Gil may give what the role was, not what it became.
    expect(await rolesOf(tenant, 'user-hal')).toEqual([]);
  });

  it('ignores membership events that another service published', async () => {
    const tenant = randomUUID();
    // The broker refuses `tenancy.*` routing keys from another user on `events`; another service
    // can still route the type there through an exchange of its own, under its own user id.
    const attacker = await connect(rabbitmq.url('audit'));
    try {
      const channel = await attacker.createConfirmChannel();
      await channel.assertExchange('audit.spoof', 'fanout', { durable: false, autoDelete: true });
      await channel.bindExchange(EVENTS_EXCHANGE, 'audit.spoof', '');
      const forged = {
        id: randomUUID(),
        type: TENANCY_EVENTS.memberAdded,
        tenantId: tenant,
        correlationId: 'forged',
        occurredAt: new Date().toISOString(),
        payload: { subject: 'user-mallory', version: 1, systemRole: 'owner' },
      };
      channel.publish(
        'audit.spoof',
        TENANCY_EVENTS.memberAdded,
        Buffer.from(JSON.stringify(forged)),
        { userId: 'audit', messageId: forged.id },
      );
      await channel.waitForConfirms();
      await channel.unbindExchange(EVENTS_EXCHANGE, 'audit.spoof', '');
    } finally {
      await attacker.close();
    }
    // A genuine event afterwards, on the same queue: once it is applied, the forged one was seen.
    await giveOwner(tenant, 1);
    expect((await assignments(tenant)).map((row) => row.subject)).toEqual([OWNER]);
  });

  it('takes away everything a removed member had in that tenant, and nothing in another', async () => {
    await giveOwner(TENANT, 1);
    await giveOwner(OTHER_TENANT, 1);
    await publishAs('tenancy', TENANCY_EVENTS.memberRemoved, TENANT, {
      subject: OWNER,
      version: 2,
      removedBy: 'user-manager',
    });
    expect(
      await eventually(
        () => assignments(TENANT),
        (rows) => rows.length === 0,
      ),
    ).toEqual([]);
    expect(changes(await outbox(TENANT))).toHaveLength(2);
    expect(await assignments(OTHER_TENANT)).toEqual([{ subject: OWNER, system_role: 'owner' }]);
  });

  it('applies membership events by version, not by arrival: a late addition gives nothing back', async () => {
    const tenant = randomUUID();
    await giveOwner(tenant, 1);
    await publishAs('tenancy', TENANCY_EVENTS.memberRemoved, tenant, {
      subject: OWNER,
      version: 3,
    });
    await eventually(
      () => assignments(tenant),
      (rows) => rows.length === 0,
    );
    // An addition older than the removal arrives late (say, after a retry): it changes nothing and
    // is not answered. A newer marker event shows when it has been handled.
    const late = await publishAs('tenancy', TENANCY_EVENTS.memberAdded, tenant, {
      subject: OWNER,
      version: 2,
      systemRole: 'owner',
    });
    const marker = await publishAs('tenancy', TENANCY_EVENTS.memberAdded, tenant, {
      subject: 'user-bo',
      version: 1,
    });
    await eventually(
      () => outbox(tenant),
      (rows) => answers(rows).some((row) => row.payload['requestId'] === marker),
    );
    expect(await assignments(tenant)).toEqual([]);
    expect(answers(await outbox(tenant)).map((row) => row.payload['requestId'])).not.toContain(
      late,
    );
  });

  it('keeps who is a member, through additions, confirmations and removals in any order', async () => {
    const tenant = randomUUID();
    const isMember = async (subject: string) =>
      (await postgresAccessStore(pool).grantsOf(tenant, subject)).member;
    const until = (subject: string, member: boolean) =>
      eventually(
        () => isMember(subject),
        (value) => value === member,
      );
    const publish = (type: string, subject: string, version: number) =>
      publishAs('tenancy', type, tenant, { subject, version });
    const { memberAdded, memberConfirmed, memberRemoved } = TENANCY_EVENTS;

    await publish(memberAdded, 'user-ivy', 10);
    await publish(memberConfirmed, 'user-jo', 11);
    expect(await until('user-ivy', true)).toBe(true);
    expect(await until('user-jo', true)).toBe(true);
    expect(await isMember('user-nobody')).toBe(false);
    // Another tenant knows nothing of them.
    expect((await postgresAccessStore(pool).grantsOf(OTHER_TENANT, 'user-jo')).member).toBe(false);

    // A removal is reserved at a later version than the one that happened (docs/adr/0031).
    expect(await postgresAccessStore(pool).beginRemoval(tenant, 'user-ivy', 13)).toBe('begun');
    await publish(memberRemoved, 'user-ivy', 12);
    expect(await until('user-ivy', false)).toBe(false);
    // Late words of before change nothing; a marker shows when they were handled.
    await publish(memberConfirmed, 'user-ivy', 9);
    await publish(memberConfirmed, 'user-marker', 14);
    expect(await until('user-marker', true)).toBe(true);
    expect(await isMember('user-ivy')).toBe(false);
  });

  it('ends a reserved removal that a later confirmation overtook, and no newer one', async () => {
    const tenant = randomUUID();
    const store = postgresAccessStore(pool);
    const row = (subject: string) =>
      withTenantTransaction(pool, tenant, async (client) => {
        const { rows } = await client.query<{ removing: boolean; member: boolean }>(
          'SELECT removing, member FROM membership_versions WHERE subject = $1',
          [subject],
        );
        return rows[0];
      });
    const confirm = (subject: string, version: number) =>
      withTenantTransaction(pool, tenant, (client) =>
        postgresMembershipWriter(client, tenant).recordMembership(subject, version, true),
      );
    await store.beginRemoval(tenant, 'user-stays', 5);
    await confirm('user-stays', 6);
    expect(await row('user-stays')).toEqual({ removing: false, member: true });
    await store.beginRemoval(tenant, 'user-goes', 8);
    await confirm('user-goes', 7);
    expect(await row('user-goes')).toEqual({ removing: true, member: true });
    // Still a member until the removal happens.
    expect((await store.grantsOf(tenant, 'user-goes')).member).toBe(true);
  });

  it('takes nobody for a member whose removal an older version of this service applied', async () => {
    const tenant = randomUUID();
    await withTenantTransaction(pool, tenant, async (client) => {
      await postgresMembershipWriter(client, tenant).recordMembership('user-gone', 5, true);
      // As that version did: the order of the changes, and not a word about the membership.
      await client.query(
        'UPDATE membership_versions SET version = 6, removing = false WHERE subject = $1',
        ['user-gone'],
      );
    });
    expect((await postgresAccessStore(pool).grantsOf(tenant, 'user-gone')).member).toBe(false);
  });
});
