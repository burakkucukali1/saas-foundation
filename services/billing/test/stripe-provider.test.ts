// The Stripe adapter offline: webhook verification and normalization run here with the SDK's own
// test signatures (Stripe.webhooks.generateTestHeaderString). Its API calls need Stripe's test mode
// and the user's test keys: test-integration/stripe-test-mode.test.ts.
import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { stripeConfig } from '../src/infrastructure/stripe/config.ts';
import {
  normalizeEvent,
  statusOf,
  STRIPE_API_VERSION,
  stripePaymentProvider,
  stripeSubscription,
} from '../src/infrastructure/stripe/stripe-provider.ts';
import { SAMPLE_INVOICE, webhookContract } from './support/payment-provider-contract.ts';

// Fictional placeholders of the right form: no Stripe account has them, and no call is made.
const SETTINGS = {
  STRIPE_SECRET_KEY: 'sk_test_placeholder000000000000', // gitleaks:allow (fictional)
  STRIPE_WEBHOOK_SECRET: 'whsec_placeholder000000000000', // gitleaks:allow (fictional)
  STRIPE_PRICES: 'team=price_placeholderteam',
};
const WRONG_SECRET = 'whsec_another0000000000000'; // gitleaks:allow (fictional)

function event(type: string, object: Record<string, unknown>, id = 'evt_placeholder'): string {
  return JSON.stringify({
    id,
    object: 'event',
    api_version: STRIPE_API_VERSION,
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    pending_webhooks: 0,
    request: null,
    type,
    data: { object },
  });
}

/** SAMPLE_INVOICE as Stripe sends it: amounts in cents, times in seconds. */
function invoiceObject(
  customerId: string,
  change: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: SAMPLE_INVOICE.externalId,
    object: 'invoice',
    customer: customerId,
    amount_due: SAMPLE_INVOICE.amount,
    amount_paid: SAMPLE_INVOICE.amount,
    currency: SAMPLE_INVOICE.currency,
    status: SAMPLE_INVOICE.status,
    created: SAMPLE_INVOICE.issuedAt.getTime() / 1000,
    ...change,
  };
}

function normalized(type: string, object: object): ReturnType<typeof normalizeEvent> {
  return normalizeEvent(JSON.parse(event(type, { ...object })) as Stripe.Event);
}

webhookContract('Stripe', () => {
  const provider = stripePaymentProvider(stripeConfig.parse(SETTINGS));
  return {
    provider,
    delivery: ({ eventId, customerId, kind, signedAt, secret }) => {
      const payload = {
        subscription: () =>
          event(
            'customer.subscription.updated',
            { id: 'sub_placeholder', object: 'subscription', customer: customerId },
            eventId,
          ),
        invoice: () => event('invoice.paid', invoiceObject(customerId), eventId),
        ignored: () => event('customer.updated', { id: customerId, object: 'customer' }, eventId),
      }[kind]();
      const signature = Stripe.webhooks.generateTestHeaderString({
        payload,
        secret: secret === 'wrong' ? WRONG_SECRET : SETTINGS.STRIPE_WEBHOOK_SECRET,
        ...(signedAt === undefined ? {} : { timestamp: Math.floor(signedAt.getTime() / 1000) }),
      });
      return Promise.resolve({ body: Buffer.from(payload, 'utf8'), signature });
    },
  };
});

describe('the Stripe adapter', () => {
  it('pins the API version the SDK is built for', () => {
    expect(Stripe.API_VERSION).toBe(STRIPE_API_VERSION);
  });

  it('counts a trial as paid, a renewal Stripe still retries as past due, everything else as ended', () => {
    expect(['active', 'trialing'].map(statusOf)).toEqual(['active', 'active']);
    expect(statusOf('past_due')).toBe('past-due');
    // Unpaid: Stripe's retries are over, so the plan is no longer paid for.
    for (const status of [
      'unpaid',
      'canceled',
      'incomplete',
      'incomplete_expired',
      'paused',
      'new-one',
    ]) {
      expect(statusOf(status)).toBe('ended');
    }
  });

  it('reads the plan from the price and the period from the item', () => {
    const subscription = {
      id: 'sub_placeholder',
      status: 'active',
      cancel_at_period_end: true,
      items: {
        data: [{ price: { id: 'price_placeholderteam' }, current_period_end: 1_800_000_000 }],
      },
    } as unknown as Stripe.Subscription;
    const plans = (price: string) => (price === 'price_placeholderteam' ? 'team' : null);
    expect(stripeSubscription(subscription, plans)).toEqual({
      externalId: 'sub_placeholder',
      plan: 'team',
      status: 'active',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: new Date(1_800_000_000_000),
    });
    expect(stripeSubscription(subscription, () => null).plan).toBeNull();
  });

  it('keeps what an open invoice charges, not the nothing paid on it yet', () => {
    const open = normalized(
      'invoice.finalized',
      invoiceObject('cus_placeholder', { status: 'open', amount_paid: 0 }),
    );
    expect(open).toMatchObject({
      kind: 'invoice',
      invoice: { status: 'open', amount: SAMPLE_INVOICE.amount },
    });
  });

  it('ignores an invoice without a status, and an object that is not what its type says', () => {
    expect(
      normalized('invoice.paid', invoiceObject('cus_placeholder', { status: null })),
    ).toMatchObject({ kind: 'ignored' });
    expect(
      normalized('customer.subscription.updated', invoiceObject('cus_placeholder')),
    ).toMatchObject({ kind: 'ignored' });
  });

  it('keeps the customer of a completed checkout', () => {
    const completed = normalizeEvent(
      JSON.parse(
        event('checkout.session.completed', {
          id: 'cs_placeholder',
          object: 'checkout.session',
          customer: 'cus_placeholder',
        }),
      ) as Stripe.Event,
    );
    expect(completed).toEqual({
      kind: 'subscription',
      id: 'evt_placeholder',
      customerId: 'cus_placeholder',
    });
  });

  it('refuses settings without a price for every plan, or of the wrong form', () => {
    expect(stripeConfig.safeParse(SETTINGS).success).toBe(true);
    for (const change of [
      { STRIPE_PRICES: '' },
      { STRIPE_PRICES: 'unknown=price_placeholder' },
      { STRIPE_PRICES: 'team=placeholder' },
      { STRIPE_SECRET_KEY: 'pk_test_placeholder000000000000' },
      { STRIPE_WEBHOOK_SECRET: 'placeholder000000000000' },
    ]) {
      expect(stripeConfig.safeParse({ ...SETTINGS, ...change }).success).toBe(false);
    }
  });
});
