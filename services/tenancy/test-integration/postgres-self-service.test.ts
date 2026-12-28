import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  createPool,
  runMigrations,
  withSettingsTransaction,
  withTenantTransaction,
} from '@workspace/db';
import { createLogger } from '@workspace/logger';
import { OUTBOX_RELAY_SETTING } from '@workspace/messaging';
import { startTestPostgres, type TestPostgres } from '@workspace/testing';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  provisioningUseCases,
  type OwnerConfirmations,
  type ProvisioningUseCases,
} from '../src/application/provisioning.ts';
import {
  ProvisioningFailedError,
  ProvisioningInProgressError,
} from '../src/application/provisioning.ts';
import { HasTenantError, selfServiceUseCases } from '../src/application/self-service.ts';
import { SERVICE_NAME } from '../src/config.ts';
import { postgresProvisioningStore } from '../src/infrastructure/postgres-provisioning-store.ts';
import { postgresSelfServiceOwners } from '../src/infrastructure/postgres-self-service-owners.ts';
import { SUBJECT_SETTING } from '../src/infrastructure/postgres-tenant-directory.ts';
import { fakeListeners, recordingWelcomeMailer } from '../test/support/fake-self-service.ts';
import {
  fakeConfirmations,
  inMemorySiloDatabases,
} from '../test/support/in-memory-provisioning.ts';

// Self-service tenants on a real database (docs/adr/0039), migrated by the service's own migrations
// and used through the app role: the saga stores and publishes how the tenant came to be, and a
// user's own sagas and memberships are read across tenants as theirs only. The access service's
// answer is faked here; test-integration/provisioning.test.ts runs the real one.

const logger = createLogger({ name: 'tenancy-self-service-it', level: 'silent' });
const NOW = new Date('2026-12-28T10:00:00.000Z');
// Fictional users.
const CAROL = 'c0c0c0c0-0000-4000-8000-00000000000c';
const DAVE = 'd0d0d0d0-0000-4000-8000-00000000000d';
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

function provisioning(
  confirmations: OwnerConfirmations = fakeConfirmations(),
): ProvisioningUseCases {
  return provisioningUseCases({
    store: postgresProvisioningStore(app()),
    silos: inMemorySiloDatabases(),
    confirmations,
    clock: () => NOW,
    newId: randomUUID,
  });
}

/** The provisioned events in the outbox, as the relay sees them (all tenants). */
async function provisionedEvents(): Promise<{ tenant_id: string; payload: unknown }[]> {
  return withSettingsTransaction(app(), { [OUTBOX_RELAY_SETTING]: 'on' }, async (client) => {
    const { rows } = await client.query<{ tenant_id: string; payload: unknown }>(
      `SELECT tenant_id, payload FROM outbox WHERE type = 'tenancy.tenant.provisioned.v1'`,
    );
    return rows;
  });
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
  migratorPool = createPool({
    connectionString: migratorUrl,
    applicationName: 'tenancy-it',
    logger,
  });
  // The locks hold a connection each, next to the transactions.
  appPool = createPool({
    connectionString: postgres.connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
    applicationName: 'tenancy-self-service-it',
    logger,
    max: 4,
  });
});

afterAll(async () => {
  await appPool?.end();
  await migratorPool?.end();
  await postgres?.stop();
});

beforeEach(async () => {
  await migrator().query('TRUNCATE tenants, memberships, outbox CASCADE');
});

/** Self-service over the database, with the confirmations of `listeners`. */
function selfServiceOn(listeners = fakeListeners()) {
  return selfServiceUseCases({
    owners: postgresSelfServiceOwners(app()),
    listen: () => listeners.listen(),
    provisioning: (confirmations) => provisioning(confirmations),
    welcome: recordingWelcomeMailer(),
  });
}

const LANTERN = { slug: 'lantern-studio', name: 'Lantern Studio', locale: 'en' } as const;
const CAROL_USER = { subject: CAROL, email: 'carol@example.test' };

describe('self-service tenants on the database', () => {
  it('makes the tenant, publishes its origin, and refuses the same user a second one', async () => {
    const listeners = fakeListeners();
    const welcome = recordingWelcomeMailer();
    const selfService = selfServiceUseCases({
      owners: postgresSelfServiceOwners(app()),
      listen: () => listeners.listen(),
      provisioning: (confirmations) => provisioning(confirmations),
      welcome,
    });
    const user = { subject: CAROL, email: 'carol@example.test' };

    const tenant = await selfService.create(user, {
      slug: 'lantern-studio',
      name: 'Lantern Studio',
      locale: 'en',
    });

    expect(await provisionedEvents()).toEqual([
      { tenant_id: tenant.id, payload: { placement: 'pool', origin: 'self-service' } },
    ]);
    expect(await postgresSelfServiceOwners(app()).isMember(CAROL)).toBe(true);
    await expect(
      selfService.create(user, { slug: 'second-lantern', name: 'Second', locale: 'en' }),
    ).rejects.toThrow(HasTenantError);
    expect(welcome.sent).toHaveLength(1);
  });

  it("publishes an operator's tenant as the operator's", async () => {
    const result = await provisioning().provision({
      slug: 'harbor-lights',
      name: 'Harbor Lights',
      owner: DAVE,
      placement: 'pool',
    });
    expect(await provisionedEvents()).toEqual([
      { tenant_id: result.tenantId, payload: { placement: 'pool', origin: 'operator' } },
    ]);
  });

  it("finds a user's unfinished tenant before it has a member, and only theirs", async () => {
    const store = postgresProvisioningStore(app());
    const owners = postgresSelfServiceOwners(app());
    const tenantId = randomUUID();
    await store.register(
      tenantId,
      {
        slug: 'lantern-studio',
        name: 'Lantern Studio',
        owner: CAROL,
        placement: 'pool',
        origin: 'self-service',
      },
      NOW,
    );

    expect(await owners.unfinishedSlug(CAROL)).toBe('lantern-studio');
    expect(await owners.isMember(CAROL)).toBe(false);
    expect(await owners.unfinishedSlug(DAVE)).toBeUndefined();

    await store.beginCompensation(tenantId, NOW);
    expect(await owners.unfinishedSlug(CAROL)).toBe('lantern-studio');
    await store.fail(tenantId, 'fictional failure', NOW);
    expect(await owners.unfinishedSlug(CAROL)).toBeUndefined();
  });

  it('shows a user their own sagas only, and lets them change none', async () => {
    await postgresProvisioningStore(app()).register(
      randomUUID(),
      { slug: 'lantern-studio', name: 'Lantern Studio', owner: CAROL, placement: 'pool' },
      NOW,
    );
    const asUser = (subject: string, sql: string) =>
      withSettingsTransaction(app(), { [SUBJECT_SETTING]: subject }, (client) => client.query(sql));

    expect((await asUser(DAVE, 'SELECT tenant_id FROM provisioning_sagas')).rowCount).toBe(0);
    expect((await asUser(CAROL, 'SELECT tenant_id FROM provisioning_sagas')).rowCount).toBe(1);
    expect(
      (await asUser(CAROL, `UPDATE provisioning_sagas SET state = 'completed'`)).rowCount,
    ).toBe(0);
    expect((await asUser(CAROL, 'DELETE FROM provisioning_sagas')).rowCount).toBe(0);
    await expect(
      asUser(
        CAROL,
        `INSERT INTO provisioning_sagas (tenant_id, owner_subject, state, started_at, updated_at)
         VALUES (gen_random_uuid(), 'c0c0c0c0-0000-4000-8000-00000000000c', 'running', now(), now())`,
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('makes one tenant of two requests of a user at once', async () => {
    const selfService = selfServiceOn();
    const results = await Promise.allSettled([
      selfService.create(CAROL_USER, LANTERN),
      selfService.create(CAROL_USER, { ...LANTERN, slug: 'lantern-two' }),
    ]);
    expect(results.map((result) => result.status).toSorted()).toEqual(['fulfilled', 'rejected']);
    const refused = results.find((result) => result.status === 'rejected');
    expect(refused?.reason).toBeInstanceOf(ProvisioningInProgressError);
    const store = postgresProvisioningStore(app());
    const sagas = await Promise.all([
      store.findBySlug(LANTERN.slug),
      store.findBySlug('lantern-two'),
    ]);
    expect(sagas.filter((saga) => saga !== undefined)).toHaveLength(1);
  });

  it('keeps a self-service origin when a later run, without one, finishes the tenant', async () => {
    const silent = fakeConfirmations();
    silent.answering = false;
    const request = {
      slug: 'lantern-studio',
      name: 'Lantern Studio',
      owner: CAROL,
      placement: 'pool',
    } as const;
    await expect(
      provisioning(silent).provision({ ...request, origin: 'self-service' }),
    ).rejects.toThrow(ProvisioningFailedError);
    const result = await provisioning().provision(request);
    expect(await provisionedEvents()).toEqual([
      { tenant_id: result.tenantId, payload: { placement: 'pool', origin: 'self-service' } },
    ]);
  });

  it('finishes an unfinished tenant whose owner is a member already, with its own slug', async () => {
    const store = postgresProvisioningStore(app());
    const tenantId = randomUUID();
    await store.register(
      tenantId,
      { ...LANTERN, owner: CAROL, placement: 'pool', origin: 'self-service' },
      NOW,
    );
    // The process died after the owner step.
    await store.addOwner(tenantId, CAROL, 'req-1', NOW);
    const selfService = selfServiceOn();
    await expect(
      selfService.create(CAROL_USER, { ...LANTERN, slug: 'other-lantern' }),
    ).rejects.toThrow(ProvisioningInProgressError);
    const tenant = await selfService.create(CAROL_USER, LANTERN);
    expect(tenant.id).toBe(tenantId);
    expect(await provisionedEvents()).toEqual([
      { tenant_id: tenantId, payload: { placement: 'pool', origin: 'self-service' } },
    ]);
  });

  it('counts a membership of a tenant that is not active', async () => {
    const tenantId = randomUUID();
    await withTenantTransaction(app(), tenantId, async (client) => {
      await client.query(
        `INSERT INTO tenants (id, slug, name, placement, created_at, status)
         VALUES ($1, 'harbor-lights', 'Harbor Lights', 'pool', $2, 'failed')`,
        [tenantId, NOW],
      );
      await client.query(
        'INSERT INTO memberships (tenant_id, subject, created_at) VALUES ($1, $2, $3)',
        [tenantId, CAROL, NOW],
      );
    });
    expect(await postgresSelfServiceOwners(app()).isMember(CAROL)).toBe(true);
    await expect(selfServiceOn().create(CAROL_USER, LANTERN)).rejects.toThrow(HasTenantError);
  });

  it('holds one request of a user at a time', async () => {
    const owners = postgresSelfServiceOwners(app());
    const release = await owners.lock(CAROL);
    expect(release).toBeDefined();
    expect(await owners.lock(CAROL)).toBeUndefined();
    const other = await owners.lock(DAVE);
    expect(other).toBeDefined();
    await other?.();
    await release?.();
    const again = await owners.lock(CAROL);
    expect(again).toBeDefined();
    await again?.();
  });
});
