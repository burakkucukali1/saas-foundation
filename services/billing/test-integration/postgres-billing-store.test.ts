import { randomBytes } from 'node:crypto';
import path from 'node:path';
import {
  createPool,
  rowSecurityProblems,
  runMigrations,
  withSettingsTransaction,
  withTenantTransaction,
} from '@workspace/db';
import { createLogger } from '@workspace/logger';
import { OUTBOX_RELAY_SETTING } from '@workspace/messaging';
import { startTestPostgres, type TestPostgres } from '@workspace/testing';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { billingUseCases } from '../src/application/billing.ts';
import { SERVICE_NAME } from '../src/config.ts';
import type { Invoice, Subscription } from '../src/domain/billing.ts';
import { fakePaymentProvider } from '../src/infrastructure/fake/fake-provider.ts';
import {
  postgresBillingStore,
  WEBHOOK_RESOLVER_SETTING,
} from '../src/infrastructure/postgres-billing-store.ts';

// The PostgreSQL adapter against a real database, migrated by the service's own migrations and used
// through the app role, as in production. Each test starts from empty tables.

const logger = createLogger({ name: 'billing-it', level: 'silent' });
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

// Fictional tenants.
const TENANT_A = '0a0a0a0a-0000-4000-8000-00000000000a';
const TENANT_B = '0b0b0b0b-0000-4000-8000-00000000000b';
const WEB = 'https://app.example.test';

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
    applicationName: 'billing-it',
    logger,
    max: 10,
  });
});

afterAll(async () => {
  await appPool?.end();
  await migratorPool?.end();
  await postgres?.stop();
});

beforeEach(async () => {
  await migrator().query('TRUNCATE provider_refs, subscriptions, invoices, outbox, inbox');
});

/** The outbox as the relay sees it (all tenants). */
async function outbox(): Promise<{ tenant_id: string; type: string; payload: unknown }[]> {
  return withSettingsTransaction(app(), { [OUTBOX_RELAY_SETTING]: 'on' }, async (client) => {
    const { rows } = await client.query<{ tenant_id: string; type: string; payload: unknown }>(
      'SELECT tenant_id, type, payload FROM outbox ORDER BY occurred_at',
    );
    return rows;
  });
}

function world() {
  const store = postgresBillingStore(app());
  const fake = fakePaymentProvider({
    publicUrl: 'http://billing.test',
    clock: () => new Date(),
    secret: randomBytes(32),
  });
  const billing = billingUseCases({
    store,
    provider: fake,
    webOrigin: WEB,
    clock: () => new Date(),
  });
  const deliveries: { body: Uint8Array; signature: string }[] = [];
  fake.onWebhook(async (body, signature) => {
    deliveries.push({ body, signature });
    await billing.receiveWebhook(body, signature, 'webhook-it');
  });
  return { store, fake, billing, deliveries };
}

async function subscribe(w: ReturnType<typeof world>, tenantId: string): Promise<void> {
  const { url } = await w.billing.startCheckout(
    tenantId,
    'team',
    '/t/acme',
    'checkout-correlation',
  );
  const id = /\/([0-9a-f-]{36})$/.exec(url)?.[1];
  if (id === undefined) throw new Error('no session id');
  await w.fake.pay(id);
}

describe('the billing tables', () => {
  it('are under row-level security that the app role cannot bypass', async () => {
    expect(await rowSecurityProblems(app())).toEqual([]);
    const w = world();
    await subscribe(w, TENANT_A);
    const seen = await withTenantTransaction(app(), TENANT_B, async (client) => {
      const counts: (number | null)[] = [];
      // One query after another: a client runs one at a time.
      for (const table of ['provider_refs', 'subscriptions', 'invoices']) {
        counts.push((await client.query(`SELECT 1 FROM ${table}`)).rowCount);
      }
      return counts;
    });
    expect(seen).toEqual([0, 0, 0]);
    await expect(
      withTenantTransaction(app(), TENANT_B, (client) =>
        client.query(
          `INSERT INTO provider_refs (tenant_id, provider, kind, external_id)
           VALUES ($1, 'fake', 'customer', 'cus_fake_other')`,
          [TENANT_A],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('let the webhook resolver find the tenant of a customer, and nothing else', async () => {
    const w = world();
    await subscribe(w, TENANT_A);
    const customer = await w.store.customerOf(TENANT_A, 'fake');
    if (customer === undefined) throw new Error('no customer');
    expect(await w.store.tenantOfCustomer('fake', customer)).toBe(TENANT_A);
    expect(await w.store.tenantOfCustomer('fake', 'cus_fake_unknown')).toBeUndefined();
    expect(await w.store.tenantOfCustomer('stripe', customer)).toBeUndefined();
    const resolver = await withSettingsTransaction(
      app(),
      { [WEBHOOK_RESOLVER_SETTING]: 'on' },
      async (client) => {
        const refs = await client.query('SELECT kind FROM provider_refs');
        const subscriptions = await client.query('SELECT 1 FROM subscriptions');
        return { kinds: refs.rows, subscriptions: subscriptions.rowCount };
      },
    );
    // The customer only, not the subscription.
    expect(resolver).toEqual({ kinds: [{ kind: 'customer' }], subscriptions: 0 });
    await expect(
      withSettingsTransaction(app(), { [WEBHOOK_RESOLVER_SETTING]: 'on' }, (client) =>
        client.query('DELETE FROM provider_refs'),
      ),
    ).resolves.toMatchObject({ rowCount: 0 });
    // Inside another tenant's transaction the resolver setting opens nothing.
    const inTenant = await withSettingsTransaction(
      app(),
      { 'app.tenant_id': TENANT_B, [WEBHOOK_RESOLVER_SETTING]: 'on' },
      async (client) => (await client.query('SELECT 1 FROM provider_refs')).rowCount,
    );
    expect(inTenant).toBe(0);
  });

  it('keep one customer per tenant, and a customer id to one tenant', async () => {
    const store = postgresBillingStore(app());
    const [first, second] = await Promise.all([
      store.addCustomer(TENANT_A, 'fake', 'cus_fake_one'),
      store.addCustomer(TENANT_A, 'fake', 'cus_fake_two'),
    ]);
    expect(first).toBe(second);
    // A unique violation, not a quiet drop: the id is another tenant's.
    await expect(store.addCustomer(TENANT_B, 'fake', first)).rejects.toMatchObject({
      code: '23505',
    });
  });
});

describe('syncs with the provider', () => {
  it('store the subscription, its invoice and the event together', async () => {
    const w = world();
    await subscribe(w, TENANT_A);
    expect(await w.store.readSubscription(TENANT_A)).toMatchObject({
      provider: 'fake',
      plan: 'team',
      status: 'active',
      version: 1,
    });
    expect(await w.store.listInvoices(TENANT_A, 10)).toEqual([
      expect.objectContaining({ amount: 1900, currency: 'eur', status: 'paid' }),
    ]);
    expect(await outbox()).toEqual([
      {
        tenant_id: TENANT_A,
        type: 'billing.subscription.changed.v1',
        payload: {
          plan: 'team',
          status: 'active',
          cancelAtPeriodEnd: false,
          version: 1,
          actor: { kind: 'system' },
        },
      },
    ]);
  });

  it('keep an invoice’s status moving forward, whatever order its deliveries come in', async () => {
    const store = postgresBillingStore(app());
    await store.addCustomer(TENANT_A, 'fake', 'cus_fake_one');
    const invoice = (status: Invoice['status']): Invoice => ({
      externalId: 'in_fake_one',
      amount: 1900,
      currency: 'eur',
      status,
      issuedAt: new Date('2026-12-20T10:00:00.000Z'),
    });
    for (const status of ['paid', 'open', 'draft', 'paid'] as const) {
      await store.sync(TENANT_A, 'fake', undefined, () =>
        Promise.resolve({ invoice: invoice(status), events: [] }),
      );
    }
    expect((await store.listInvoices(TENANT_A, 10)).map((each) => each.status)).toEqual(['paid']);
    // Uncollectible may still be paid later.
    await store.sync(TENANT_A, 'fake', undefined, () =>
      Promise.resolve({
        invoice: { ...invoice('uncollectible'), externalId: 'in_fake_two' },
        events: [],
      }),
    );
    await store.sync(TENANT_A, 'fake', undefined, () =>
      Promise.resolve({ invoice: { ...invoice('paid'), externalId: 'in_fake_two' }, events: [] }),
    );
    expect((await store.listInvoices(TENANT_A, 10)).map((each) => each.status)).toEqual([
      'paid',
      'paid',
    ]);
  });

  it('record each webhook delivery once in the inbox', async () => {
    const w = world();
    await subscribe(w, TENANT_A);
    const first = w.deliveries[0];
    if (first === undefined) throw new Error('no delivery');
    expect(await w.billing.receiveWebhook(first.body, first.signature, 'again')).toBe('duplicate');
    // The inbox is under FORCE ROW LEVEL SECURITY: read it as the tenant.
    const inbox = await withTenantTransaction(app(), TENANT_A, async (client) =>
      client.query<{ consumer: string }>('SELECT consumer FROM inbox'),
    );
    expect(inbox.rows).toEqual([{ consumer: 'webhooks-fake' }, { consumer: 'webhooks-fake' }]);
  });

  it('forget the delivery when the sync fails, so the provider’s retry is handled', async () => {
    const store = postgresBillingStore(app());
    await store.addCustomer(TENANT_A, 'fake', 'cus_fake_one');
    const message = { consumer: 'webhooks-fake', eventId: 'evt_retry' };
    await expect(
      store.sync(TENANT_A, 'fake', message, () => Promise.reject(new Error('provider down'))),
    ).rejects.toThrow('provider down');
    expect(await store.sync(TENANT_A, 'fake', message, () => Promise.resolve({ events: [] }))).toBe(
      'applied',
    );
  });

  it('name the user of a change whose webhook comes before the provider’s answer', async () => {
    const store = postgresBillingStore(app());
    const fake = fakePaymentProvider({
      publicUrl: 'http://billing.test',
      clock: () => new Date(),
      secret: randomBytes(32),
    });
    const answers: Promise<string>[] = [];
    const billing = billingUseCases({
      store,
      provider: {
        ...fake,
        setCancelAtPeriodEnd: async (id, cancel) => {
          const before = answers.length;
          await fake.setCancelAtPeriodEnd(id, cancel);
          // Until the webhook waits for the tenant's lock, which this request holds.
          await vi.waitFor(
            async () => {
              expect(answers).toHaveLength(before + 1);
              const { rows } = await migrator().query(
                `SELECT 1 FROM pg_locks WHERE NOT granted AND locktype IN ('transactionid', 'tuple')`,
              );
              expect(rows).toHaveLength(1);
            },
            { timeout: 4_000 },
          );
        },
      },
      webOrigin: WEB,
      clock: () => new Date(),
    });
    fake.onWebhook(async (body, signature) => {
      const answer = billing.receiveWebhook(body, signature, 'webhook-it');
      answers.push(answer);
      await answer;
    });
    await subscribe({ store, fake, billing, deliveries: [] }, TENANT_A);
    await billing.setCancelAtPeriodEnd(TENANT_A, true, 'user-a', 'request-it');
    expect(await Promise.all(answers)).toEqual(['applied', 'applied', 'applied']);
    expect((await outbox()).slice(1).map(({ payload }) => payload)).toEqual([
      {
        plan: 'team',
        status: 'active',
        cancelAtPeriodEnd: true,
        version: 2,
        actor: { kind: 'user', subject: 'user-a' },
      },
    ]);
  });

  it('run one after another per tenant, so no change is lost', async () => {
    const store = postgresBillingStore(app());
    await store.addCustomer(TENANT_A, 'fake', 'cus_fake_one');
    const next = (current: Subscription | undefined): Subscription => ({
      provider: 'fake',
      externalId: 'sub_fake_one',
      plan: 'team',
      status: 'active',
      cancelAtPeriodEnd: (current?.version ?? 0) % 2 === 0,
      currentPeriodEnd: null,
      version: (current?.version ?? 0) + 1,
    });
    await Promise.all(
      Array.from({ length: 5 }, () =>
        store.sync(TENANT_A, 'fake', undefined, async (current) => {
          // A provider call that takes a while, inside the tenant's lock.
          await new Promise((resolve) => setTimeout(resolve, 20));
          return { subscription: next(current), events: [] };
        }),
      ),
    );
    expect((await store.readSubscription(TENANT_A))?.version).toBe(5);
  });
});
