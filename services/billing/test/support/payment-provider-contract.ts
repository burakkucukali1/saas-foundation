// The PaymentProvider contract (docs/adr/0037): what every adapter must do, in two suites. The webhook
// suite runs offline against every adapter (signed deliveries are made with the provider's own
// signing scheme). The API suite talks to the provider: it runs against the fake one always, and
// against Stripe's test mode only with the user's test keys (test-integration/stripe-test-mode.test.ts).
// A new adapter passes both before it is used.
import { describe, expect, it } from 'vitest';
import type { PaymentProvider } from '../../src/application/provider.ts';
import { WebhookSignatureError } from '../../src/application/provider.ts';
import type { BillingPlanKey } from '../../src/domain/billing.ts';

export interface SignedDelivery {
  readonly body: Uint8Array;
  readonly signature: string;
}

export interface WebhookHarness {
  readonly provider: PaymentProvider;
  /**
   * A delivery of the provider's event `eventId`, signed as the provider signs it: one that changes
   * the customer's subscription, a paid invoice (`SAMPLE_INVOICE`), or one billing does not need.
   * `signedAt` defaults to now; `secret` 'wrong' signs with another secret.
   */
  readonly delivery: (options: {
    readonly eventId: string;
    readonly customerId: string;
    readonly kind: 'subscription' | 'invoice' | 'ignored';
    readonly signedAt?: Date;
    readonly secret?: 'right' | 'wrong';
  }) => Promise<SignedDelivery>;
}

export interface ApiHarness {
  readonly provider: PaymentProvider;
  /** Subscribes the customer to the plan and pays, as the customer would on the hosted page. */
  readonly subscribe: (customerId: string, plan: BillingPlanKey) => Promise<void>;
}

const RETURN_URL = 'https://app.example.test/t/acme';

/** The invoice an `invoice` delivery carries, in the provider's own form there. */
export const SAMPLE_INVOICE = {
  externalId: 'in_one',
  amount: 1900,
  currency: 'eur',
  status: 'paid',
  issuedAt: new Date('2026-12-20T10:00:00.000Z'),
} as const;

export function webhookContract(name: string, harness: () => WebhookHarness): void {
  describe(`${name}: webhooks of the PaymentProvider contract`, () => {
    it('reads a signed delivery that changes a subscription as whose subscription to read again', async () => {
      const { provider, delivery } = harness();
      const signed = await delivery({
        eventId: 'evt_one',
        customerId: 'cus_one',
        kind: 'subscription',
      });
      expect(await provider.parseWebhook(signed.body, signed.signature)).toEqual({
        kind: 'subscription',
        id: 'evt_one',
        customerId: 'cus_one',
      });
    });

    it('reads a signed invoice delivery as the invoice to keep, for its customer', async () => {
      const { provider, delivery } = harness();
      const signed = await delivery({
        eventId: 'evt_five',
        customerId: 'cus_one',
        kind: 'invoice',
      });
      expect(await provider.parseWebhook(signed.body, signed.signature)).toEqual({
        kind: 'invoice',
        id: 'evt_five',
        customerId: 'cus_one',
        invoice: SAMPLE_INVOICE,
      });
    });

    it('marks a signed event billing does not need as ignored, with its id', async () => {
      const { provider, delivery } = harness();
      const signed = await delivery({ eventId: 'evt_two', customerId: 'cus_one', kind: 'ignored' });
      const event = await provider.parseWebhook(signed.body, signed.signature);
      expect(event).toMatchObject({ kind: 'ignored', id: 'evt_two' });
    });

    it('refuses a delivery without a signature, with a wrong one, or signed too long ago', async () => {
      const { provider, delivery } = harness();
      const base = { eventId: 'evt_three', customerId: 'cus_one', kind: 'subscription' } as const;
      const right = await delivery(base);
      const wrong = await delivery({ ...base, secret: 'wrong' });
      const old = await delivery({ ...base, signedAt: new Date(Date.now() - 60 * 60 * 1000) });
      await expect(provider.parseWebhook(right.body, undefined)).rejects.toThrow(
        WebhookSignatureError,
      );
      await expect(provider.parseWebhook(wrong.body, wrong.signature)).rejects.toThrow(
        WebhookSignatureError,
      );
      await expect(provider.parseWebhook(old.body, old.signature)).rejects.toThrow(
        WebhookSignatureError,
      );
      await expect(provider.parseWebhook(right.body, 'garbage')).rejects.toThrow(
        WebhookSignatureError,
      );
    });

    it('refuses a body changed after it was signed', async () => {
      const { provider, delivery } = harness();
      const signed = await delivery({
        eventId: 'evt_four',
        customerId: 'cus_one',
        kind: 'subscription',
      });
      const text = Buffer.from(signed.body).toString('utf8').replace('cus_one', 'cus_two');
      await expect(
        provider.parseWebhook(Buffer.from(text, 'utf8'), signed.signature),
      ).rejects.toThrow(WebhookSignatureError);
    });
  });
}

export function apiContract(name: string, harness: () => ApiHarness): void {
  describe(`${name}: calls of the PaymentProvider contract`, () => {
    it('creates distinct customers, each without a subscription', async () => {
      const { provider } = harness();
      const first = await provider.createCustomer('0a0a0a0a-0000-4000-8000-00000000000a');
      const second = await provider.createCustomer('0b0b0b0b-0000-4000-8000-00000000000b');
      expect(first).not.toBe(second);
      expect(await provider.readSubscription(first)).toBeNull();
    });

    it('gives hosted checkout and portal pages at absolute URLs', async () => {
      const { provider } = harness();
      const customerId = await provider.createCustomer('0a0a0a0a-0000-4000-8000-00000000000a');
      const checkout = await provider.createCheckoutSession({
        customerId,
        tenantId: '0a0a0a0a-0000-4000-8000-00000000000a',
        plan: 'team',
        successUrl: RETURN_URL,
        cancelUrl: RETURN_URL,
      });
      const portal = await provider.createPortalSession(customerId, RETURN_URL);
      for (const { url } of [checkout, portal]) expect(new URL(url).protocol).toMatch(/^https?:$/);
    });

    it('reads a paid subscription as active for its plan, then cancelled at period end, then resumed', async () => {
      const { provider, subscribe } = harness();
      const customerId = await provider.createCustomer('0a0a0a0a-0000-4000-8000-00000000000a');
      await subscribe(customerId, 'team');
      const active = await provider.readSubscription(customerId);
      expect(active).toMatchObject({ plan: 'team', status: 'active', cancelAtPeriodEnd: false });
      expect(active?.currentPeriodEnd?.getTime()).toBeGreaterThan(Date.now());
      if (active === null) throw new Error('no subscription');
      await provider.setCancelAtPeriodEnd(active.externalId, true);
      expect(await provider.readSubscription(customerId)).toMatchObject({
        externalId: active.externalId,
        status: 'active',
        cancelAtPeriodEnd: true,
      });
      await provider.setCancelAtPeriodEnd(active.externalId, false);
      expect(await provider.readSubscription(customerId)).toMatchObject({
        cancelAtPeriodEnd: false,
      });
    });
  });
}
