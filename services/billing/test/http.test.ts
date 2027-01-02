import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createLogger } from '@workspace/logger';
import { afterEach, describe, expect, it } from 'vitest';
import type { BillingStore } from '../src/application/billing.ts';
import { billingUseCases } from '../src/application/billing.ts';
import { fakePaymentProvider, fakeSignature } from '../src/infrastructure/fake/fake-provider.ts';
import { createServiceApp, openApiDocument } from '../src/presentation/http/app.ts';
import { bearer, fakeAccessClient, fakeVerifier } from './support/fake-access.ts';
import { inMemoryBillingStore } from './support/in-memory-billing-store.ts';

// The HTTP layer with the in-memory store, the fake provider, a fake token verifier and a fake
// access service; the PostgreSQL adapter is covered in test-integration/. Every test starts its own
// world, so no test depends on what another one bought.

const TENANT = '0a0a0a0a-0000-4000-8000-00000000000a';
const OTHER_TENANT = '0b0b0b0b-0000-4000-8000-00000000000b';
const WEB = 'https://app.example.test';
// Fictional users: a manager of TENANT's billing, a reader of it, a user without permissions, and a
// user the access service cannot answer for.
const MANAGER = 'user-manager';
const READER = 'user-reader';
const STRANGER = 'user-stranger';
const UNANSWERED = 'user-unanswered';

interface Delivery {
  readonly body: Buffer;
  readonly signature: string;
}

interface WorldOptions {
  /**
   * 'in-process' hands the fake's deliveries straight to billing; 'captured' keeps them, so a test
   * sends them over HTTP itself.
   */
  readonly webhooks?: 'in-process' | 'captured';
  /** Runs billing as without a configured provider. */
  readonly noProvider?: boolean;
  /** Changes the store, for example to make its writes fail. */
  readonly store?: (store: ReturnType<typeof inMemoryBillingStore>) => BillingStore;
}

const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

/** A running billing service of its own, with the fake provider and fake access. */
async function world(options: WorldOptions = {}) {
  const secret = randomBytes(32);
  const store = inMemoryBillingStore();
  const access = fakeAccessClient((check) => {
    if (check.subject === UNANSWERED) throw new Error('outage');
    if (check.tenantId !== TENANT) return false;
    if (check.subject === MANAGER) return true;
    return check.subject === READER && check.permission === 'billing.subscription.read';
  });
  const logLines: string[] = [];
  const fake = fakePaymentProvider({
    publicUrl: 'http://billing.example.test',
    clock: () => new Date(),
    secret,
  });
  const billing = billingUseCases({
    store: options.store?.(store) ?? store,
    provider: options.noProvider === true ? undefined : fake,
    webOrigin: WEB,
    clock: () => new Date(),
  });
  const captured: Delivery[] = [];
  fake.onWebhook(async (body, signature) => {
    if (options.webhooks === 'captured') {
      captured.push({ body: Buffer.from(body), signature });
      return;
    }
    await billing.receiveWebhook(body, signature, 'webhook');
  });
  const app = createServiceApp({
    logger: createLogger({
      name: 'billing-test',
      destination: {
        write: (line: string) => {
          logLines.push(line);
        },
      },
    }),
    billing,
    provider: fake,
    fakePages: fake,
    verifier: fakeVerifier,
    access,
    readiness: { database: () => Promise.resolve() },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  closers.push(
    () =>
      new Promise((resolve) =>
        server.close(() => {
          resolve();
        }),
      ),
  );
  const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;

  const get = (route: string, subject = READER, tenantId = TENANT) =>
    fetch(`${base}/tenants/${tenantId}/${route}`, { headers: bearer(subject) });
  const post = (route: string, body: unknown, subject = MANAGER, tenantId = TENANT) =>
    fetch(`${base}/tenants/${tenantId}/${route}`, {
      method: 'POST',
      headers: { ...bearer(subject), 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  /** A hosted page of the fake, by the path of the URL the provider gave. */
  const page = (url: string, suffix = '', method = 'GET') =>
    fetch(`${base}${new URL(url).pathname}${suffix}`, { method, redirect: 'manual' });
  const deliver = (body: Buffer, signature: string | undefined) =>
    fetch(`${base}/webhooks/fake`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(signature === undefined ? {} : { 'fake-signature': signature }),
      },
      body,
    });

  /** Buys the team plan on the hosted checkout page. */
  async function subscribe(): Promise<void> {
    const started = await post('checkout-sessions', { plan: 'team', returnPath: '/t/acme' });
    const { url } = (await started.json()) as { url: string };
    expect((await page(url, '/pay', 'POST')).status).toBe(303);
  }

  return {
    secret,
    store,
    access,
    logLines,
    captured,
    base,
    get,
    post,
    page,
    deliver,
    subscribe,
  };
}

describe('billing over HTTP, with the fake provider', () => {
  it('shows the plans and no subscription before anything was bought', async () => {
    const { get } = await world();
    const response = await get('billing');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      provider: 'fake',
      plans: [{ key: 'team', name: 'Team' }],
      subscription: null,
    });
  });

  it('pays on the hosted checkout page and comes back to the tenant page, subscribed', async () => {
    const { post, page, get } = await world();
    const started = await post('checkout-sessions', { plan: 'team', returnPath: '/t/acme' });
    expect(started.status).toBe(201);
    const { url } = (await started.json()) as { url: string };
    const checkout = await page(url);
    expect(checkout.status).toBe(200);
    expect(checkout.headers.get('content-type')).toContain('text/html');
    expect(checkout.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(checkout.headers.get('referrer-policy')).toBe('no-referrer');
    const html = await checkout.text();
    expect(html).toContain('Team');
    expect(html).toContain('19.00 EUR');
    const paid = await page(url, '/pay', 'POST');
    expect(paid.status).toBe(303);
    expect(paid.headers.get('location')).toBe(`${WEB}/t/acme`);
    expect(paid.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await (await get('billing')).json()).toMatchObject({
      subscription: { provider: 'fake', plan: 'team', status: 'active', cancelAtPeriodEnd: false },
    });
    expect(await (await get('invoices')).json()).toEqual({
      items: [expect.objectContaining({ amount: 1900, currency: 'eur', status: 'paid' })],
    });
  });

  it('answers 409 for a second checkout while subscribed', async () => {
    const { post, subscribe } = await world();
    await subscribe();
    const second = await post('checkout-sessions', { plan: 'team', returnPath: '/t/acme' });
    expect(second.status).toBe(409);
  });

  it('cancels at the period end and resumes the subscription', async () => {
    const { post, store, subscribe } = await world();
    await subscribe();
    const cancelled = await post('subscription/cancel', undefined);
    expect(cancelled.status).toBe(200);
    expect(await cancelled.json()).toMatchObject({ status: 'active', cancelAtPeriodEnd: true });
    expect(store.published.at(-1)?.payload).toMatchObject({
      actor: { kind: 'user', subject: MANAGER },
    });
    const resumed = await post('subscription/resume', undefined);
    expect(resumed.status).toBe(200);
    expect(await resumed.json()).toMatchObject({ cancelAtPeriodEnd: false });
    expect(store.published.at(-1)?.payload).toMatchObject({
      cancelAtPeriodEnd: false,
      actor: { kind: 'user', subject: MANAGER },
    });
  });

  it('answers 409 for cancelling without a subscription', async () => {
    const { post } = await world();
    expect((await post('subscription/cancel', undefined)).status).toBe(409);
  });

  it('ends the subscription in the hosted portal and comes back', async () => {
    const { post, page, get, subscribe } = await world();
    await subscribe();
    const opened = await post('portal-sessions', { returnPath: '/t/acme/billing' });
    expect(opened.status).toBe(201);
    const { url } = (await opened.json()) as { url: string };
    const portal = await page(url);
    expect(portal.status).toBe(200);
    expect(portal.headers.get('referrer-policy')).toBe('no-referrer');
    const ended = await page(url, '/end', 'POST');
    expect(ended.status).toBe(303);
    expect(ended.headers.get('location')).toBe(`${WEB}/t/acme/billing`);
    expect(await (await get('billing')).json()).toMatchObject({
      subscription: { status: 'ended' },
    });
  });

  it('refuses a return path that is not a tenant page, and an unknown plan', async () => {
    const { post } = await world();
    for (const body of [
      { plan: 'team', returnPath: 'https://evil.example/t/acme' },
      { plan: 'team', returnPath: '//evil.example' },
      { plan: 'enterprise', returnPath: '/t/acme' },
    ]) {
      expect((await post('checkout-sessions', body)).status).toBe(400);
    }
    for (const returnPath of ['/account', '/t/acme/', '/t/acme/settings', '/t/acme/billing/x']) {
      expect((await post('portal-sessions', { returnPath })).status, returnPath).toBe(400);
    }
  });

  it('answers 404 for a hosted page that does not exist', async () => {
    const { base } = await world();
    expect((await fetch(`${base}/fake-provider/checkout/not-an-id`)).status).toBe(404);
    const missing = '00000000-0000-4000-8000-000000000000';
    expect((await fetch(`${base}/fake-provider/portal/${missing}`)).status).toBe(404);
    const pay = await fetch(`${base}/fake-provider/checkout/${missing}/pay`, { method: 'POST' });
    expect(pay.status).toBe(404);
  });
});

describe('the webhook endpoint', () => {
  it('applies a signed delivery sent without a token, and publishes the change once', async () => {
    const { deliver, captured, get, store, subscribe } = await world({ webhooks: 'captured' });
    await subscribe();
    expect(await (await get('billing')).json()).toMatchObject({ subscription: null });
    expect(captured).not.toHaveLength(0);
    for (const { body, signature } of captured) {
      const response = await deliver(body, signature);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ received: true });
    }
    expect(await (await get('billing')).json()).toMatchObject({
      subscription: { plan: 'team', status: 'active' },
    });
    expect(store.published).toHaveLength(1);
  });

  it('answers 200 for a delivery it had already, and changes nothing', async () => {
    const { deliver, captured, get, store, subscribe } = await world({ webhooks: 'captured' });
    await subscribe();
    for (const { body, signature } of captured) await deliver(body, signature);
    const before = await (await get('billing')).json();
    const published = store.published.length;
    for (const { body, signature } of captured) {
      expect((await deliver(body, signature)).status).toBe(200);
    }
    expect(await (await get('billing')).json()).toEqual(before);
    expect(store.published).toHaveLength(published);
  });

  it('answers 500 when the delivery cannot be stored, so the provider sends it again', async () => {
    const { deliver, captured, subscribe } = await world({
      webhooks: 'captured',
      store: (store) => ({ ...store, sync: () => Promise.reject(new Error('database down')) }),
    });
    await subscribe();
    const [first] = captured;
    if (first === undefined) throw new Error('The checkout delivered nothing.');
    expect((await deliver(first.body, first.signature)).status).toBe(500);
  });

  it('logs the outcome of a delivery, never the provider’s customer', async () => {
    const { deliver, captured, logLines, subscribe, store } = await world({ webhooks: 'captured' });
    await subscribe();
    const customer = await store.customerOf(TENANT, 'fake');
    for (const { body, signature } of captured) await deliver(body, signature);
    const received = logLines.filter((line) => line.includes('webhook received'));
    expect(received).not.toHaveLength(0);
    expect(customer).toBeDefined();
    for (const line of logLines) expect(line).not.toContain(customer);
  });

  it('answers 200 also for a signed delivery it does not need', async () => {
    const { deliver, secret } = await world();
    const body = Buffer.from(
      JSON.stringify({ id: 'evt_http', type: 'customer.updated', customer: 'cus_fake_x' }),
    );
    const response = await deliver(body, fakeSignature(secret, new Date(), body));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true });
  });

  it('answers 400 for a missing or wrong signature, so the provider sends it again', async () => {
    const { deliver } = await world();
    const body = Buffer.from(
      JSON.stringify({ id: 'evt_bad', type: 'subscription.deleted', customer: 'cus_fake_x' }),
    );
    expect((await deliver(body, undefined)).status).toBe(400);
    const wrong = await deliver(body, fakeSignature(randomBytes(32), new Date(), body));
    expect(wrong.status).toBe(400);
    expect(wrong.headers.get('content-type')).toContain('application/problem+json');
  });

  it('answers 413 for a body over the limit, before reading it all', async () => {
    const { deliver } = await world();
    const response = await deliver(Buffer.alloc(300 * 1024, 'x'), 't=1,v1=00');
    expect(response.status).toBe(413);
  });
});

/** Every operation, with a body it accepts and the permission it needs. */
const OPERATIONS = [
  { route: 'billing', method: 'GET', write: false },
  { route: 'invoices', method: 'GET', write: false },
  {
    route: 'checkout-sessions',
    method: 'POST',
    write: true,
    body: { plan: 'team', returnPath: '/t/acme' },
  },
  { route: 'portal-sessions', method: 'POST', write: true, body: { returnPath: '/t/acme' } },
  { route: 'subscription/cancel', method: 'POST', write: true },
  { route: 'subscription/resume', method: 'POST', write: true },
] as const;

describe('access to billing', () => {
  const call = (
    w: Awaited<ReturnType<typeof world>>,
    operation: (typeof OPERATIONS)[number],
    subject: string,
    tenantId = TENANT,
  ) =>
    operation.method === 'GET'
      ? w.get(operation.route, subject, tenantId)
      : w.post(
          operation.route,
          'body' in operation ? operation.body : undefined,
          subject,
          tenantId,
        );

  it.each([
    ['no token', {}],
    ['an invalid token', { authorization: 'Bearer expired-token' }],
  ])('answers 401 with %s, before asking the access service', async (_case, headers) => {
    const { base, access } = await world();
    const response = await fetch(`${base}/tenants/${TENANT}/billing`, { headers });
    expect(response.status).toBe(401);
    expect(access.checks).toHaveLength(0);
  });

  it('asks for the operation’s permission in the tenant of the path, forwarding the token', async () => {
    const { get, access } = await world();
    expect((await get('billing')).status).toBe(200);
    expect(access.checks.at(-1)).toEqual({
      token: 'token-of-user-reader',
      subject: READER,
      tenantId: TENANT,
      permission: 'billing.subscription.read',
    });
  });

  it.each(OPERATIONS)('lets a reader $method $route only if it reads', async (operation) => {
    const w = await world();
    const response = await call(w, operation, READER);
    if (operation.write) {
      expect(response.status).toBe(403);
    } else {
      expect(response.status).toBe(200);
    }
  });

  it.each(OPERATIONS)(
    'denies $method $route to a user without permissions and in another tenant',
    async (operation) => {
      const w = await world();
      expect((await call(w, operation, STRANGER)).status).toBe(403);
      expect((await call(w, operation, MANAGER, OTHER_TENANT)).status).toBe(403);
    },
  );

  it('answers 503 to every change, and still reads, when no provider is configured', async () => {
    const { get, post } = await world({ noProvider: true });
    const refused = [
      await post('checkout-sessions', { plan: 'team', returnPath: '/t/acme' }),
      await post('portal-sessions', { returnPath: '/t/acme' }),
      await post('subscription/cancel', undefined),
      await post('subscription/resume', undefined),
    ];
    for (const response of refused) {
      expect(response.status, response.url).toBe(503);
      expect(await response.json()).toMatchObject({ detail: 'Billing is not configured.' });
    }
    const read = await get('billing');
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ provider: null, subscription: null });
  });

  it('fails closed with 503 when the access service gives no decision', async () => {
    const { get } = await world();
    expect((await get('billing', UNANSWERED)).status).toBe(503);
  });
});

describe('openapi.json', () => {
  it('is up to date with the operations (run `pnpm openapi` after changing them)', () => {
    const committed: unknown = JSON.parse(
      readFileSync(path.join(import.meta.dirname, '..', 'openapi.json'), 'utf8'),
    );
    expect(committed).toEqual(openApiDocument());
  });
});
