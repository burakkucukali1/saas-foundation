// The PaymentProvider port on Stripe (docs/adr/0037), with the official SDK (stripe-node), which only
// this folder may import (.dependency-cruiser.mjs). Hosted Checkout and the hosted customer portal
// only: card data never reaches billing. The API version is pinned to the one the SDK version is
// built for, so a SDK update that changes it is a reviewed change here. What was checked: the call
// shapes against the SDK's own type definitions (tsc), and webhook verification by running it
// (test/stripe-provider.test.ts). The calls against Stripe's test mode are not run without the
// user's test keys (test-integration/stripe-test-mode.test.ts): unverified until then.
import Stripe from 'stripe';
import type { PaymentProvider, WebhookEvent } from '../../application/provider.ts';
import { WebhookSignatureError } from '../../application/provider.ts';
import type {
  BillingPlanKey,
  Invoice,
  InvoiceStatus,
  ProviderSubscription,
  SubscriptionStatus,
} from '../../domain/billing.ts';
import type { StripeConfig } from './config.ts';

export const STRIPE_PROVIDER = 'stripe';

/** The API version stripe-node 23.4.0 is built for (its `ApiVersion`). */
export const STRIPE_API_VERSION = '2026-12-16.endive';

/** Events that change what billing reads of a subscription; every other one is ignored. */
const SUBSCRIPTION_EVENTS: ReadonlySet<string> = new Set([
  'checkout.session.completed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.paused',
  'customer.subscription.resumed',
]);

const INVOICE_EVENTS: ReadonlySet<string> = new Set([
  'invoice.finalized',
  'invoice.paid',
  'invoice.payment_failed',
  'invoice.marked_uncollectible',
  'invoice.voided',
]);

const INVOICE_STATUSES: ReadonlySet<string> = new Set([
  'draft',
  'open',
  'paid',
  'uncollectible',
  'void',
]);

/**
 * Stripe's status in billing's words: what pays for the plan, and what does not. `past_due`: Stripe
 * still retries the payment, and the plan stays. `unpaid`: the retries are over, so the plan ends
 * (docs/adr/0037), as does every status that is not paid for.
 */
export function statusOf(status: string): SubscriptionStatus {
  if (status === 'active' || status === 'trialing') return 'active';
  if (status === 'past_due') return 'past-due';
  return 'ended';
}

function idOf(value: string | { readonly id: string } | null): string | undefined {
  if (value === null) return undefined;
  return typeof value === 'string' ? value : value.id;
}

function isInvoiceStatus(value: string): value is InvoiceStatus {
  return INVOICE_STATUSES.has(value);
}

export function stripeSubscription(
  subscription: Stripe.Subscription,
  planOf: (priceId: string) => BillingPlanKey | null,
): ProviderSubscription {
  // A subscription of billing has one item, the plan's price; the period lives on the item.
  const item = subscription.items.data[0];
  return {
    externalId: subscription.id,
    plan: item === undefined ? null : planOf(item.price.id),
    status: statusOf(subscription.status),
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    currentPeriodEnd: item === undefined ? null : new Date(item.current_period_end * 1000),
  };
}

export function stripeInvoice(invoice: Stripe.Invoice): Invoice | undefined {
  if (invoice.status === null || !isInvoiceStatus(invoice.status)) return undefined;
  return {
    externalId: invoice.id,
    // What the invoice charges, also before it is paid (amount_paid is 0 until then).
    amount: invoice.amount_due,
    currency: invoice.currency,
    status: invoice.status,
    issuedAt: new Date(invoice.created * 1000),
  };
}

/** Normalizes a verified event: whose subscription to read again, and an invoice to keep. */
export function normalizeEvent(event: Stripe.Event): WebhookEvent {
  const ignored: WebhookEvent = { kind: 'ignored', id: event.id, type: event.type };
  if (event.type === 'checkout.session.completed') {
    const customerId = idOf(event.data.object.customer);
    return customerId === undefined ? ignored : { kind: 'subscription', id: event.id, customerId };
  }
  if (SUBSCRIPTION_EVENTS.has(event.type) && event.data.object.object === 'subscription') {
    const customerId = idOf(event.data.object.customer);
    return customerId === undefined ? ignored : { kind: 'subscription', id: event.id, customerId };
  }
  if (INVOICE_EVENTS.has(event.type) && event.data.object.object === 'invoice') {
    const customerId = idOf(event.data.object.customer);
    const invoice = stripeInvoice(event.data.object);
    if (customerId === undefined || invoice === undefined) return ignored;
    return { kind: 'invoice', id: event.id, customerId, invoice };
  }
  return ignored;
}

export function stripePaymentProvider(config: StripeConfig): PaymentProvider {
  const stripe = new Stripe(config.STRIPE_SECRET_KEY, {
    apiVersion: STRIPE_API_VERSION,
    // A sync reads Stripe while it holds the tenant's lock: at most about 10 s, and as long again for
    // a change a user asked for. A webhook that waits longer than the lock's 5 s is delivered again
    // (docs/adr/0037, 0066).
    maxNetworkRetries: 1,
    timeout: 5_000,
  });
  const plans = new Map([...config.STRIPE_PRICES].map(([plan, price]) => [price, plan]));
  const planOf = (priceId: string): BillingPlanKey | null => plans.get(priceId) ?? null;

  function priceOf(plan: BillingPlanKey): string {
    const price = config.STRIPE_PRICES.get(plan);
    if (price === undefined) throw new Error(`No Stripe price for ${plan}.`);
    return price;
  }

  return {
    name: STRIPE_PROVIDER,
    signatureHeader: 'stripe-signature',

    async createCustomer(tenantId) {
      const customer = await stripe.v1.customers.create({ metadata: { tenantId } });
      return customer.id;
    },

    async createCheckoutSession(request) {
      const session = await stripe.v1.checkout.sessions.create({
        mode: 'subscription',
        customer: request.customerId,
        client_reference_id: request.tenantId,
        metadata: { tenantId: request.tenantId },
        line_items: [{ price: priceOf(request.plan), quantity: 1 }],
        success_url: request.successUrl,
        cancel_url: request.cancelUrl,
      });
      if (session.url === null)
        throw new Error('Stripe returned a checkout session without a URL.');
      return { url: session.url };
    },

    async createPortalSession(customerId, returnUrl) {
      const session = await stripe.v1.billingPortal.sessions.create({
        customer: customerId,
        return_url: returnUrl,
      });
      return { url: session.url };
    },

    async setCancelAtPeriodEnd(subscriptionId, cancel) {
      await stripe.v1.subscriptions.update(subscriptionId, { cancel_at_period_end: cancel });
    },

    async readSubscription(customerId) {
      const { data } = await stripe.v1.subscriptions.list({
        customer: customerId,
        status: 'all',
        limit: 10,
      });
      const subscriptions = data.map((subscription) => stripeSubscription(subscription, planOf));
      return (
        subscriptions.find((subscription) => subscription.status !== 'ended') ??
        subscriptions[0] ??
        null
      );
    },

    async parseWebhook(body, signature) {
      if (signature === undefined) throw new WebhookSignatureError();
      try {
        const event = stripe.webhooks.constructEvent(
          Buffer.from(body),
          signature,
          config.STRIPE_WEBHOOK_SECRET,
        );
        return await Promise.resolve(normalizeEvent(event));
      } catch (error) {
        if (error instanceof Stripe.errors.StripeSignatureVerificationError) {
          throw new WebhookSignatureError();
        }
        throw error;
      }
    },
  };
}
