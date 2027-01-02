import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  billingUseCases,
  BillingNotConfiguredError,
  NoCustomerError,
  NoSubscriptionError,
  SubscriptionExistsError,
  type BillingUseCases,
} from '../src/application/billing.ts';
import { WebhookSignatureError } from '../src/application/provider.ts';
import { BillingRuleError } from '../src/domain/billing.ts';
import {
  fakePaymentProvider,
  fakeSignature,
  type FakePaymentProvider,
} from '../src/infrastructure/fake/fake-provider.ts';
import { inMemoryBillingStore } from './support/in-memory-billing-store.ts';

// The use cases with the fake provider and the in-memory store. The fake delivers its webhooks to
// receiveWebhook as main.ts connects it, so these follow the whole path of a real delivery.

const TENANT = '0a0a0a0a-0000-4000-8000-00000000000a';
const OTHER_TENANT = '0b0b0b0b-0000-4000-8000-00000000000b';
const ALICE = 'user-a';
const BOB = 'user-b';
/** Who acted, in the events. */
const SYSTEM = { kind: 'system' };
const user = (subject: string) => ({ kind: 'user', subject });
const WEB = 'https://app.example.test';
const PATH = '/t/acme';
/** The correlation id of the checkout request. */
const CHECKOUT = 'checkout-correlation';

interface World {
  readonly billing: BillingUseCases;
  readonly fake: FakePaymentProvider;
  readonly store: ReturnType<typeof inMemoryBillingStore>;
  readonly secret: Buffer;
  readonly deliveries: { body: Uint8Array; signature: string }[];
  /** What billing answered to each delivery. */
  readonly answers: Promise<string>[];
}

type Fake = ReturnType<typeof fakePaymentProvider>;

/** `changed`: the fake provider with some of its operations replaced. */
function world(changed: (fake: Fake) => Partial<Fake> = () => ({})): World {
  const secret = randomBytes(32);
  const store = inMemoryBillingStore();
  const fake = fakePaymentProvider({
    publicUrl: 'http://billing.test',
    clock: () => new Date(),
    secret,
  });
  const billing = billingUseCases({
    store,
    provider: { ...fake, ...changed(fake) },
    webOrigin: WEB,
    clock: () => new Date(),
  });
  const deliveries: { body: Uint8Array; signature: string }[] = [];
  const answers: Promise<string>[] = [];
  fake.onWebhook(async (body, signature) => {
    deliveries.push({ body, signature });
    const answer = billing.receiveWebhook(body, signature, 'webhook-correlation');
    answers.push(answer);
    await answer;
  });
  return { billing, fake, store, secret, deliveries, answers };
}

function sessionIdOf(url: string): string {
  const id = /\/([0-9a-f-]{36})$/.exec(url)?.[1];
  if (id === undefined) throw new Error(`no session id in ${url}`);
  return id;
}

async function subscribe(w: World, tenantId = TENANT): Promise<void> {
  const { url } = await w.billing.startCheckout(tenantId, 'team', PATH, CHECKOUT);
  await w.fake.pay(sessionIdOf(url));
}

async function endInPortal(w: World): Promise<void> {
  const { url } = await w.billing.openPortal(TENANT, PATH);
  await w.fake.endNow(sessionIdOf(url));
}

describe('a subscription through the provider’s hosted pages', () => {
  it('starts active on the team plan once paid, and publishes the plan with version 1', async () => {
    const w = world();
    expect((await w.billing.getBilling(TENANT)).subscription).toBeNull();
    await subscribe(w);
    const { subscription } = await w.billing.getBilling(TENANT);
    expect(subscription).toMatchObject({
      provider: 'fake',
      plan: 'team',
      status: 'active',
      cancelAtPeriodEnd: false,
      version: 1,
    });
    expect(
      w.store.published.map(({ tenantId, type, payload }) => ({ tenantId, type, payload })),
    ).toEqual([
      {
        tenantId: TENANT,
        type: 'billing.subscription.changed.v1',
        payload: {
          plan: 'team',
          status: 'active',
          cancelAtPeriodEnd: false,
          version: 1,
          actor: SYSTEM,
        },
      },
    ]);
  });

  it('keeps the invoice the payment produced', async () => {
    const w = world();
    await subscribe(w);
    expect(await w.billing.listInvoices(TENANT, 10)).toEqual([
      expect.objectContaining({ amount: 1900, currency: 'eur', status: 'paid' }),
    ]);
    expect(await w.billing.listInvoices(OTHER_TENANT, 10)).toEqual([]);
  });

  it('sends the browser back to the tenant page of the web app, and nowhere else', async () => {
    const w = world();
    const { url } = await w.billing.startCheckout(TENANT, 'team', PATH, CHECKOUT);
    expect(w.fake.checkout(sessionIdOf(url))?.cancelUrl).toBe(`${WEB}${PATH}`);
    for (const path of [
      '//evil.example',
      'https://evil.example/t/acme',
      '/t/acme/../x',
      '/account',
    ]) {
      await expect(w.billing.startCheckout(TENANT, 'team', path, CHECKOUT)).rejects.toThrow(
        BillingRuleError,
      );
    }
  });

  it('refuses a second checkout while a subscription is current', async () => {
    const w = world();
    await subscribe(w);
    await expect(w.billing.startCheckout(TENANT, 'team', PATH, CHECKOUT)).rejects.toThrow(
      SubscriptionExistsError,
    );
  });

  it('cancels at the end of the period and resumes, one version each', async () => {
    const w = world();
    await subscribe(w);
    const cancelled = await w.billing.setCancelAtPeriodEnd(TENANT, true, ALICE, 'request-1');
    expect(cancelled).toMatchObject({
      status: 'active',
      cancelAtPeriodEnd: true,
      version: 2,
    });
    const resumed = await w.billing.setCancelAtPeriodEnd(TENANT, false, BOB, 'request-2');
    expect(resumed).toMatchObject({ cancelAtPeriodEnd: false, version: 3 });
    expect(w.store.published.map((event) => event.payload)).toEqual([
      { plan: 'team', status: 'active', cancelAtPeriodEnd: false, version: 1, actor: SYSTEM },
      { plan: 'team', status: 'active', cancelAtPeriodEnd: true, version: 2, actor: user(ALICE) },
      { plan: 'team', status: 'active', cancelAtPeriodEnd: false, version: 3, actor: user(BOB) },
    ]);
  });

  it('names the user although the provider’s webhook comes before its answer', async () => {
    const w = world((fake) => ({
      setCancelAtPeriodEnd: async (id, cancel) => {
        await fake.setCancelAtPeriodEnd(id, cancel);
        await vi.waitFor(() => {
          expect(w.answers).toHaveLength(delivered + 1);
        });
      },
    }));
    await subscribe(w);
    const delivered = w.answers.length;
    await w.billing.setCancelAtPeriodEnd(TENANT, true, ALICE, 'request-1');
    await Promise.all(w.answers);
    expect(w.store.published.slice(1).map((event) => event.payload)).toEqual([
      { plan: 'team', status: 'active', cancelAtPeriodEnd: true, version: 2, actor: user(ALICE) },
    ]);
  });

  it.each([
    ['the status', { status: 'past-due' }],
    ['the plan', { plan: null }],
    ['the subscription', { externalId: 'sub_fake_before' }],
    ['the status, and not the renewal', { status: 'past-due', cancelAtPeriodEnd: true }],
  ] as const)('names nobody when %s changed too, unnoticed until then', async (_what, missed) => {
    const w = world((fake) => ({
      // The stored id may be another one: the provider changes the subscription it has.
      setCancelAtPeriodEnd: (_id, cancel) => fake.setCancelAtPeriodEnd(current, cancel),
    }));
    await subscribe(w);
    const stored = await w.store.readSubscription(TENANT);
    if (stored === undefined) throw new Error('not subscribed');
    const current = stored.externalId;
    w.store.put(TENANT, { ...stored, ...missed });
    await w.billing.setCancelAtPeriodEnd(TENANT, true, ALICE, 'request-1');
    expect(w.store.published.at(-1)?.payload).toMatchObject({
      plan: 'team',
      status: 'active',
      cancelAtPeriodEnd: true,
      actor: SYSTEM,
    });
  });

  it('names nobody when the provider has the opposite of what was asked, or the end', async () => {
    for (const found of [{ cancelAtPeriodEnd: true }, { status: 'ended' }] as const) {
      const w = world((fake) => ({
        readSubscription: async (customerId) => {
          const read = await fake.readSubscription(customerId);
          return read !== null && asked ? { ...read, ...found } : read;
        },
      }));
      let asked = false;
      await subscribe(w);
      asked = true;
      await w.billing.setCancelAtPeriodEnd(TENANT, false, ALICE, 'request-1');
      expect(w.store.published.at(-1)?.payload).toMatchObject({ ...found, actor: SYSTEM });
    }
  });

  it('records a change as the system’s when the read after it fails, by its webhook', async () => {
    let failing = false;
    const w = world((fake) => ({
      readSubscription: (customerId) => {
        if (!failing) return fake.readSubscription(customerId);
        failing = false;
        return Promise.reject(new Error('provider down'));
      },
    }));
    await subscribe(w);
    const delivered = w.answers.length;
    failing = true;
    await expect(w.billing.setCancelAtPeriodEnd(TENANT, true, ALICE, 'request-1')).rejects.toThrow(
      'provider down',
    );
    expect(w.store.published).toHaveLength(1);
    await vi.waitFor(() => {
      expect(w.answers).toHaveLength(delivered + 1);
    });
    await Promise.all(w.answers);
    expect(w.store.published.at(-1)?.payload).toMatchObject({
      cancelAtPeriodEnd: true,
      actor: SYSTEM,
    });
  });

  it('ends in the portal: no plan is paid for, and a new checkout is possible', async () => {
    const w = world();
    await subscribe(w);
    await endInPortal(w);
    expect((await w.billing.getBilling(TENANT)).subscription).toMatchObject({
      status: 'ended',
      version: 2,
    });
    expect(w.store.published.at(-1)?.payload).toEqual({
      plan: null,
      status: 'ended',
      cancelAtPeriodEnd: false,
      version: 2,
      actor: SYSTEM,
    });
    await subscribe(w);
    expect((await w.billing.getBilling(TENANT)).subscription).toMatchObject({
      status: 'active',
      version: 3,
    });
  });

  it('refuses to cancel, resume or open the portal for a tenant that never subscribed', async () => {
    const w = world();
    await expect(w.billing.setCancelAtPeriodEnd(TENANT, true, ALICE, 'r')).rejects.toThrow(
      NoSubscriptionError,
    );
    await expect(w.billing.openPortal(TENANT, PATH)).rejects.toThrow(NoCustomerError);
  });
});

describe('webhook deliveries', () => {
  it('handles a delivery once, however often the provider sends it', async () => {
    const w = world();
    await subscribe(w);
    const first = w.deliveries[0];
    if (first === undefined) throw new Error('no delivery');
    const again = await w.billing.receiveWebhook(first.body, first.signature, 'retry');
    expect(again).toBe('duplicate');
    expect(w.store.published).toHaveLength(1);
  });

  it('refuses a delivery whose signature does not verify, and changes nothing', async () => {
    const w = world();
    await subscribe(w);
    const body = Buffer.from(
      JSON.stringify({ id: 'evt_forged', type: 'subscription.deleted', customer: 'cus_fake_x' }),
    );
    await expect(
      w.billing.receiveWebhook(body, fakeSignature(randomBytes(32), new Date(), body), 'forged'),
    ).rejects.toThrow(WebhookSignatureError);
    expect(w.store.published).toHaveLength(1);
  });

  it('answers a delivery for a customer it never created without touching any tenant', async () => {
    const w = world();
    const body = Buffer.from(
      JSON.stringify({ id: 'evt_stranger', type: 'subscription.updated', customer: 'cus_fake_x' }),
    );
    const signature = fakeSignature(w.secret, new Date(), body);
    expect(await w.billing.receiveWebhook(body, signature, 'stranger')).toBe('unknown-customer');
    expect(w.store.published).toEqual([]);
  });

  it('ignores an event billing does not need', async () => {
    const w = world();
    const body = Buffer.from(
      JSON.stringify({ id: 'evt_other', type: 'customer.updated', customer: 'cus_fake_x' }),
    );
    const signature = fakeSignature(w.secret, new Date(), body);
    expect(await w.billing.receiveWebhook(body, signature, 'other')).toBe('ignored');
  });

  it('reads the state from the provider, so a late delivery cannot undo a newer change', async () => {
    const w = world();
    await subscribe(w);
    await endInPortal(w);
    // The first delivery (subscription created) arrives once more, under a new event id: billing
    // reads the provider again and keeps the subscription ended.
    const created = w.deliveries[0];
    if (created === undefined) throw new Error('no delivery');
    const event = JSON.parse(Buffer.from(created.body).toString('utf8')) as Record<string, unknown>;
    const body = Buffer.from(JSON.stringify({ ...event, id: 'evt_late' }), 'utf8');
    await w.billing.receiveWebhook(body, fakeSignature(w.secret, new Date(), body), 'late');
    expect((await w.billing.getBilling(TENANT)).subscription).toMatchObject({ status: 'ended' });
    expect(w.store.published).toHaveLength(2);
  });

  it('ends a stored subscription the provider no longer knows, before it refuses a checkout', async () => {
    const w = world();
    await subscribe(w);
    // A restarted fake provider knows the customer but none of its subscriptions, as a provider
    // whose subscription was deleted there.
    const restarted = world();
    const customerId = await w.store.customerOf(TENANT, 'fake');
    const stored = await w.store.readSubscription(TENANT);
    if (customerId === undefined || stored === undefined) throw new Error('not subscribed');
    await restarted.store.addCustomer(TENANT, 'fake', customerId);
    restarted.store.put(TENANT, stored);
    const { url } = await restarted.billing.startCheckout(TENANT, 'team', PATH, CHECKOUT);
    expect(url).toContain('/fake-provider/checkout/');
    expect(restarted.store.published.map((event) => event.payload)).toEqual([
      { plan: null, status: 'ended', cancelAtPeriodEnd: false, version: 2, actor: SYSTEM },
    ]);
    // The change is traced to the checkout request that found it.
    expect(restarted.store.published[0]?.correlationId).toBe(CHECKOUT);
  });

  it('ends a stored subscription the provider no longer knows from its portal', async () => {
    const w = world();
    await subscribe(w);
    const customerId = await w.store.customerOf(TENANT, 'fake');
    const stored = await w.store.readSubscription(TENANT);
    if (customerId === undefined || stored === undefined) throw new Error('not subscribed');
    const restarted = world();
    await restarted.store.addCustomer(TENANT, 'fake', customerId);
    restarted.store.put(TENANT, stored);
    await endInPortal(restarted);
    expect((await restarted.billing.getBilling(TENANT)).subscription).toMatchObject({
      status: 'ended',
    });
    expect(restarted.store.published.map((event) => event.payload)).toEqual([
      { plan: null, status: 'ended', cancelAtPeriodEnd: false, version: 2, actor: SYSTEM },
    ]);
  });
});

describe('without a provider', () => {
  const billing = billingUseCases({
    store: inMemoryBillingStore(),
    provider: undefined,
    webOrigin: WEB,
    clock: () => new Date(),
  });

  it('shows the plans and no subscription, and starts nothing', async () => {
    expect(await billing.getBilling(TENANT)).toEqual({
      provider: null,
      plans: [{ key: 'team', name: 'Team', entitlementPlan: 'team' }],
      subscription: null,
    });
    await expect(billing.startCheckout(TENANT, 'team', PATH, CHECKOUT)).rejects.toThrow(
      BillingNotConfiguredError,
    );
    await expect(billing.receiveWebhook(Buffer.from('{}'), 'x', 'r')).rejects.toThrow(
      BillingNotConfiguredError,
    );
  });
});
