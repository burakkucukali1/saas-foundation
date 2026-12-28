import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  fakePaymentProvider,
  fakeSignature,
  type FakePaymentProvider,
} from '../src/infrastructure/fake/fake-provider.ts';
import {
  apiContract,
  SAMPLE_INVOICE,
  webhookContract,
} from './support/payment-provider-contract.ts';

const PUBLIC_URL = 'http://billing.example.test';
const RETURN_URL = 'https://app.example.test/t/acme';
const TENANT = '0a0a0a0a-0000-4000-8000-00000000000a';

function sessionIdOf(url: string): string {
  const id = /\/([0-9a-f-]{36})$/.exec(url)?.[1];
  if (id === undefined) throw new Error(`no session id in ${url}`);
  return id;
}

function fake(secret = randomBytes(32)): FakePaymentProvider {
  return fakePaymentProvider({ publicUrl: PUBLIC_URL, clock: () => new Date(), secret });
}

webhookContract('fake provider', () => {
  const secret = randomBytes(32);
  return {
    provider: fake(secret),
    delivery: ({ eventId, customerId, kind, signedAt, secret: which }) => {
      const type = {
        subscription: 'subscription.updated',
        invoice: 'invoice.paid',
        ignored: 'customer.updated',
      }[kind];
      const invoice =
        kind === 'invoice'
          ? {
              invoice: {
                id: SAMPLE_INVOICE.externalId,
                amount: SAMPLE_INVOICE.amount,
                currency: SAMPLE_INVOICE.currency,
                status: SAMPLE_INVOICE.status,
                issuedAt: SAMPLE_INVOICE.issuedAt.toISOString(),
              },
            }
          : {};
      const body = Buffer.from(
        JSON.stringify({ id: eventId, type, customer: customerId, ...invoice }),
        'utf8',
      );
      const key = which === 'wrong' ? randomBytes(32) : secret;
      return Promise.resolve({ body, signature: fakeSignature(key, signedAt ?? new Date(), body) });
    },
  };
});

apiContract('fake provider', () => {
  const provider = fake();
  return {
    provider,
    async subscribe(customerId, plan) {
      const { url } = await provider.createCheckoutSession({
        customerId,
        tenantId: TENANT,
        plan,
        successUrl: RETURN_URL,
        cancelUrl: RETURN_URL,
      });
      await provider.pay(sessionIdOf(url));
    },
  };
});

describe('the fake provider’s hosted pages', () => {
  async function checkout(
    provider: FakePaymentProvider,
  ): Promise<{ id: string; customerId: string }> {
    const customerId = await provider.createCustomer(TENANT);
    const { url } = await provider.createCheckoutSession({
      customerId,
      tenantId: TENANT,
      plan: 'team',
      successUrl: `${RETURN_URL}?paid`,
      cancelUrl: RETURN_URL,
    });
    expect(url.startsWith(`${PUBLIC_URL}/fake-provider/checkout/`)).toBe(true);
    return { id: sessionIdOf(url), customerId };
  }

  it('shows the plan and its price, takes one payment and sends the browser back', async () => {
    const provider = fake();
    const { id } = await checkout(provider);
    expect(provider.checkout(id)).toEqual({
      planName: 'Team',
      amount: 1900,
      currency: 'eur',
      cancelUrl: RETURN_URL,
    });
    expect(await provider.pay(id)).toBe(`${RETURN_URL}?paid`);
    // A paid session is gone: paying twice starts no second subscription.
    expect(provider.checkout(id)).toBeUndefined();
    expect(await provider.pay(id)).toBeUndefined();
  });

  it('delivers signed webhooks for the payment that its own verification accepts', async () => {
    const provider = fake();
    const deliveries: { body: Uint8Array; signature: string }[] = [];
    provider.onWebhook((body, signature) => {
      deliveries.push({ body, signature });
      return Promise.resolve();
    });
    const { id, customerId } = await checkout(provider);
    await provider.pay(id);
    const events = await Promise.all(
      deliveries.map(({ body, signature }) => provider.parseWebhook(body, signature)),
    );
    expect(events.map((event) => event.kind)).toEqual(['subscription', 'invoice']);
    expect(events[1]).toMatchObject({
      customerId,
      invoice: { amount: 1900, currency: 'eur', status: 'paid' },
    });
  });

  it('ends the subscription at once from the portal and sends the browser back', async () => {
    const provider = fake();
    const { id, customerId } = await checkout(provider);
    await provider.pay(id);
    const portal = await provider.createPortalSession(customerId, RETURN_URL);
    const portalId = sessionIdOf(portal.url);
    expect(provider.portal(portalId)).toEqual({ returnUrl: RETURN_URL });
    expect(await provider.endNow(portalId)).toBe(RETURN_URL);
    expect(await provider.readSubscription(customerId)).toMatchObject({ status: 'ended' });
  });

  it('forgets a page’s link after 30 minutes, and a portal link once it was used', async () => {
    let now = new Date('2026-12-28T10:00:00.000Z');
    const provider = fakePaymentProvider({ publicUrl: PUBLIC_URL, clock: () => now });
    const customerId = await provider.createCustomer(TENANT);
    const checkout = await provider.createCheckoutSession({
      customerId,
      tenantId: TENANT,
      plan: 'team',
      successUrl: RETURN_URL,
      cancelUrl: RETURN_URL,
    });
    const portal = await provider.createPortalSession(customerId, RETURN_URL);
    const used = await provider.createPortalSession(customerId, RETURN_URL);
    expect(await provider.endNow(sessionIdOf(used.url))).toBe(RETURN_URL);
    expect(await provider.endNow(sessionIdOf(used.url))).toBeUndefined();
    now = new Date(now.getTime() + 29 * 60 * 1000);
    expect(provider.checkout(sessionIdOf(checkout.url))).toBeDefined();
    now = new Date(now.getTime() + 2 * 60 * 1000);
    expect(provider.checkout(sessionIdOf(checkout.url))).toBeUndefined();
    expect(await provider.pay(sessionIdOf(checkout.url))).toBeUndefined();
    expect(provider.portal(sessionIdOf(portal.url))).toBeUndefined();
    expect(await provider.readSubscription(customerId)).toBeNull();
  });

  it('knows no session it did not create, and refuses a customer id of another provider', async () => {
    const provider = fake();
    expect(provider.checkout('00000000-0000-4000-8000-000000000000')).toBeUndefined();
    expect(provider.portal('00000000-0000-4000-8000-000000000000')).toBeUndefined();
    await expect(provider.createPortalSession('cus_other', RETURN_URL)).rejects.toThrow();
  });
});
