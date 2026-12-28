// The Stripe adapter's settings, read only when BILLING_PROVIDER is `stripe`. They are secrets or
// tied to the Stripe account: they come from the environment (a secret store in production), never
// from the repository, and are never logged.
import { z } from 'zod';
import { BILLING_PLAN_KEYS, isBillingPlan, type BillingPlanKey } from '../../domain/billing.ts';

/** `team=price_123,…`: the Stripe price of every plan of the catalog. */
const prices = z
  .string()
  .min(1)
  .transform((value, context) => {
    const entries = value.split(',').map((pair) => pair.trim().split('='));
    const mapped = new Map<BillingPlanKey, string>();
    for (const [plan, price] of entries) {
      if (plan === undefined || price === undefined || !isBillingPlan(plan)) {
        context.issues.push({
          code: 'custom',
          message: 'Every entry is plan=price of the catalog.',
          input: value,
        });
        return z.NEVER;
      }
      if (!/^price_[A-Za-z0-9]{1,250}$/.test(price)) {
        context.issues.push({
          code: 'custom',
          message: 'A price id starts with price_.',
          input: value,
        });
        return z.NEVER;
      }
      mapped.set(plan, price);
    }
    const missing = BILLING_PLAN_KEYS.filter((plan) => !mapped.has(plan));
    if (missing.length > 0) {
      context.issues.push({
        code: 'custom',
        message: `No price for ${missing.join(', ')}.`,
        input: value,
      });
      return z.NEVER;
    }
    const priced: ReadonlyMap<BillingPlanKey, string> = mapped;
    return priced;
  });

export const stripeConfig = z.object({
  /** A secret or restricted key; a test-mode key (`sk_test_…`) outside production. */
  STRIPE_SECRET_KEY: z.string().regex(/^(sk|rk)_(test|live)_[A-Za-z0-9]{10,250}$/),
  /** The signing secret of the webhook endpoint (`whsec_…`), from the Stripe dashboard or CLI. */
  STRIPE_WEBHOOK_SECRET: z.string().regex(/^whsec_[A-Za-z0-9+/=]{10,250}$/),
  STRIPE_PRICES: prices,
});

export type StripeConfig = z.infer<typeof stripeConfig>;
