import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  createAccessClient,
  startDecisionCacheInvalidation,
  type AccessCheck,
  type AccessClient,
  type DecisionCacheInvalidation,
} from '@workspace/authz';
import { createPool, runMigrations, withTenantTransaction } from '@workspace/db';
import { createLogger } from '@workspace/logger';
import { startOutboxRelay, type OutboxRelay } from '@workspace/messaging';
import {
  startTestPostgres,
  startTestRabbitMq,
  type TestPostgres,
  type TestRabbitMq,
} from '@workspace/testing';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accessUseCases } from '../src/application/access.ts';
import { assignmentsChanged } from '../src/application/events.ts';
import { membershipUseCases } from '../src/application/memberships.ts';
import { contractsCatalog } from '../src/catalog.ts';
import { SERVICE_NAME } from '../src/config.ts';
import { postgresAccessStore } from '../src/infrastructure/postgres-access-store.ts';
import { postgresMembershipWriter } from '../src/infrastructure/postgres-membership-writer.ts';
import { createServiceApp } from '../src/presentation/http/app.ts';
import { bearer, fakeVerifier } from '../test/support/fake-verifier.ts';

// Acceptance criterion of Stage 7 (docs/adr/0013), end to end: another service caches the access
// service's decisions (@workspace/authz) and sees an assignment given or taken away within
// N = 5 seconds, through the access service's outbox, its relay and RabbitMQ. Only the token
// verifier is fake; the real one is tested in packages/auth against Keycloak.

const N_SECONDS = 5;
const CONSUMER = 'decisiontest';
const TENANT = '0a0a0a0a-0000-4000-8000-00000000000a';
const OWNER = 'user-owner';
const MEMBER = 'user-member';
const READER = 'user-reader';
const logger = createLogger({ name: 'access-e2e', level: 'silent' });

let postgres: TestPostgres | undefined;
let rabbitmq: TestRabbitMq | undefined;
let pool: pg.Pool | undefined;
let relay: OutboxRelay | undefined;
let server: Server | undefined;
let invalidation: DecisionCacheInvalidation | undefined;
let client: AccessClient;
let base = '';

beforeAll(async () => {
  [postgres, rabbitmq] = await Promise.all([
    startTestPostgres({ extraServices: [SERVICE_NAME] }),
    startTestRabbitMq({ extraServices: [CONSUMER] }),
  ]);
  await runMigrations({
    service: SERVICE_NAME,
    connectionString: postgres.connectionString(`${SERVICE_NAME}_migrator`, SERVICE_NAME),
    directory: path.join(import.meta.dirname, '..', 'migrations'),
    logger,
  });
  pool = createPool({
    connectionString: postgres.connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
    applicationName: 'access-e2e',
    logger,
  });
  const store = postgresAccessStore(pool);
  await withTenantTransaction(pool, TENANT, async (connection) => {
    const writer = postgresMembershipWriter(connection, TENANT);
    for (const subject of [OWNER, MEMBER, READER]) await writer.recordMembership(subject, 1, true);
  });
  // The tenant's first owner, as provisioning will give it (Stage 8).
  await store.addAssignment(
    TENANT,
    {
      id: '0a000000-0000-4000-8000-000000000001',
      subject: OWNER,
      role: { kind: 'system', key: 'owner' },
      scope: { kind: 'tenant' },
      createdAt: new Date(),
    },
    [assignmentsChanged(OWNER, 'seed', new Date())],
  );
  relay = startOutboxRelay({
    pool,
    service: SERVICE_NAME,
    broker: { url: rabbitmq.url(SERVICE_NAME) },
    logger,
    pollIntervalMs: 100,
  });
  const app = createServiceApp({
    logger,
    access: accessUseCases({
      store,
      catalog: contractsCatalog,
      clock: () => new Date(),
      newId: () => crypto.randomUUID(),
    }),
    verifier: fakeVerifier,
    readiness: {},
  });
  const listening = app.listen(0, '127.0.0.1');
  server = listening;
  await new Promise((resolve) => listening.once('listening', resolve));
  base = `http://127.0.0.1:${String((listening.address() as AddressInfo).port)}`;

  // The other service: its own cache, kept long so that only an event can refresh it in time.
  client = createAccessClient({ baseUrl: base, cacheTtlMs: 10 * 60_000 });
  invalidation = startDecisionCacheInvalidation({
    client,
    service: CONSUMER,
    broker: { url: rabbitmq.url(CONSUMER) },
    logger,
    reconnectDelayMs: 100,
  });
  await invalidation.ready;
});

afterAll(async () => {
  await invalidation?.stop();
  const running = server;
  if (running !== undefined) await new Promise((resolve) => running.close(resolve));
  await relay?.stop();
  await pool?.end();
  await rabbitmq?.stop();
  await postgres?.stop();
});

/** May `subject` read the tenant's roles, as every member? Each test asks for its own subject. */
function mayRead(subject: string, permission = 'access.roles.read'): AccessCheck {
  return {
    token: `token-of-${subject}`,
    subject,
    tenantId: TENANT,
    permission,
  };
}

/** What no member may do without a role. */
const AUDIT = 'audit.records.read';

/** Polls the cached decision until it is `expected`; resolves with the seconds it took. */
async function decisionBecomes(check: AccessCheck, expected: boolean): Promise<number> {
  const started = Date.now();
  while ((Date.now() - started) / 1000 < N_SECONDS) {
    if ((await client.isAllowed(check)) === expected) return (Date.now() - started) / 1000;
    await sleep(50);
  }
  throw new Error(
    `the cached decision did not become ${String(expected)} within ${String(N_SECONDS)} s`,
  );
}

function asOwner(method: string, route: string, body?: unknown): Promise<Response> {
  return fetch(`${base}${route}`, {
    method,
    headers: { ...bearer(OWNER), 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe('cached decisions of another service', () => {
  it(`follow an assignment given and taken away within ${String(N_SECONDS)} seconds`, async () => {
    const check = mayRead(MEMBER, AUDIT);
    // Cached: denied, and asked again only after an event.
    expect(await client.isAllowed(check)).toBe(false);

    const role = await asOwner('POST', `/v1/tenants/${TENANT}/roles`, {
      name: 'viewers',
      permissions: [AUDIT],
    });
    const { id: roleId } = (await role.json()) as { id: string };
    const given = await asOwner('POST', `/v1/tenants/${TENANT}/assignments`, {
      subject: MEMBER,
      role: { kind: 'tenant', roleId },
    });
    expect(given.status).toBe(201);
    expect(await decisionBecomes(check, true)).toBeLessThan(N_SECONDS);

    const { id } = (await given.json()) as { id: string };
    const taken = await asOwner('DELETE', `/v1/tenants/${TENANT}/assignments/${id}`);
    expect(taken.status).toBe(204);
    expect(await decisionBecomes(check, false)).toBeLessThan(N_SECONDS);
  });

  it(`follow a member without a role who joins and leaves within ${String(N_SECONDS)} seconds`, async () => {
    const check = mayRead('user-plain');
    expect(await client.isAllowed(check)).toBe(false);
    const memberships = membershipUseCases({
      catalog: contractsCatalog,
      clock: () => new Date(),
      newId: () => crypto.randomUUID(),
    });
    const apply = (change: 'memberAdded' | 'memberRemoved', version: number): Promise<void> => {
      if (pool === undefined) throw new Error('no database');
      return withTenantTransaction(pool, TENANT, (connection) =>
        memberships[change](
          postgresMembershipWriter(connection, TENANT),
          { subject: 'user-plain', version },
          { id: crypto.randomUUID(), correlationId: 'req-1' },
        ),
      );
    };
    await apply('memberAdded', 1);
    expect(await decisionBecomes(check, true)).toBeLessThan(N_SECONDS);
    await apply('memberRemoved', 2);
    expect(await decisionBecomes(check, false)).toBeLessThan(N_SECONDS);
  });

  it(`follow a role deleted with its assignments within ${String(N_SECONDS)} seconds`, async () => {
    const check = mayRead(READER, AUDIT);
    expect(await client.isAllowed(check)).toBe(false);
    const role = await asOwner('POST', `/v1/tenants/${TENANT}/roles`, {
      name: 'readers',
      permissions: [AUDIT],
    });
    expect(role.status).toBe(201);
    const { id: roleId } = (await role.json()) as { id: string };
    const given = await asOwner('POST', `/v1/tenants/${TENANT}/assignments`, {
      subject: READER,
      role: { kind: 'tenant', roleId },
    });
    expect(given.status).toBe(201);
    expect(await decisionBecomes(check, true)).toBeLessThan(N_SECONDS);

    expect((await asOwner('DELETE', `/v1/tenants/${TENANT}/roles/${roleId}`)).status).toBe(204);
    expect(await decisionBecomes(check, false)).toBeLessThan(N_SECONDS);
  });
});
