// The Stripe adapter against Stripe's test mode: the API part of the PaymentProvider contract. It
// runs only when the person who owns the Stripe account sets test-mode settings in the environment
// of this command (never in the repository, never in CI):
//   STRIPE_TEST_SECRET_KEY  a test-mode secret key (sk_test_…; a live key is refused)
//   STRIPE_TEST_PRICES      team=price_… (a recurring test-mode price per plan)
// Until it has run, the adapter's calls are unverified (docs/adr/0037). It creates test-mode
// customers and subscriptions and deletes the customers again at the end. Nothing it reads is logged.
import Stripe from 'stripe';
import { afterAll, describe, expect, it } from 'vitest';
import { stripeConfig } from '../src/infrastructure/stripe/config.ts';
import {
  STRIPE_API_VERSION,
  stripePaymentProvider,
} from '../src/infrastructure/stripe/stripe-provider.ts';
import { apiContract } from '../test/support/payment-provider-contract.ts';

const key = process.env['STRIPE_TEST_SECRET_KEY'];
const prices = process.env['STRIPE_TEST_PRICES'];
const testMode = key !== undefined && /^(sk|rk)_test_/.test(key) && prices !== undefined;

/** Read only inside the tests, which run only in test mode. */
function settings() {
  return stripeConfig.parse({
    STRIPE_SECRET_KEY: key,
    // Unused by the API calls; the webhook part runs offline (test/stripe-provider.test.ts).
    STRIPE_WEBHOOK_SECRET: 'whsec_unusedplaceholder0000', // gitleaks:allow (fictional)
    STRIPE_PRICES: prices,
  });
}

describe.skipIf(!testMode)('Stripe test mode', () => {
  const created: string[] = [];
  const client = () => new Stripe(settings().STRIPE_SECRET_KEY, { apiVersion: STRIPE_API_VERSION });

  // Deletes the test-mode customers the run created; Stripe cancels their subscriptions with them
  // (unverified until this runs).
  afterAll(async () => {
    const stripe = client();
    await Promise.allSettled(created.splice(0).map((id) => stripe.v1.customers.del(id)));
  });

  apiContract('Stripe (test mode)', () => {
    const config = settings();
    const stripe = client();
    const provider = stripePaymentProvider(config);
    return {
      provider: {
        ...provider,
        async createCustomer(tenantId) {
          const id = await provider.createCustomer(tenantId);
          created.push(id);
          return id;
        },
      },
      async subscribe(customerId, plan) {
        // Hosted Checkout needs a browser; the test card subscribes the customer directly instead.
        // `pm_card_visa` is Stripe's test card PaymentMethod (unverified until this runs).
        const method = await stripe.v1.paymentMethods.attach('pm_card_visa', {
          customer: customerId,
        });
        await stripe.v1.customers.update(customerId, {
          invoice_settings: { default_payment_method: method.id },
        });
        const price = config.STRIPE_PRICES.get(plan);
        if (price === undefined) throw new Error(`No test price for ${plan}.`);
        await stripe.v1.subscriptions.create({ customer: customerId, items: [{ price }] });
      },
    };
  });

  it('is test mode, never live', () => {
    expect(settings().STRIPE_SECRET_KEY.includes('_test_')).toBe(true);
  });
});
