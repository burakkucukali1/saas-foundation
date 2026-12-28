// The PaymentProvider port (docs/adr/0037): everything billing asks of a payment provider. Two
// adapters: a fake one in memory (src/infrastructure/fake/, for development and tests) and Stripe
// (src/infrastructure/stripe/). Payment happens only on the provider's hosted pages: billing never
// sees card data. A new provider is a new adapter that passes the shared contract suite
// (test/support/payment-provider-contract.ts); nothing else changes.
import type { BillingPlanKey, Invoice, ProviderSubscription } from '../domain/billing.ts';

export interface CheckoutRequest {
  /** The tenant's customer at the provider (createCustomer). */
  readonly customerId: string;
  /** Recorded with the provider's objects too, for people who look at its dashboard. */
  readonly tenantId: string;
  readonly plan: BillingPlanKey;
  /** Where the hosted page sends the browser after payment, and when it is left without paying. */
  readonly successUrl: string;
  readonly cancelUrl: string;
}

/**
 * A webhook delivery, verified and normalized by the adapter. Billing does not trust what a delivery
 * says about the subscription (deliveries come late, twice and out of order): it only learns whose
 * subscription to read again. `id` is the provider's event id, the same in each delivery of the event.
 */
export type WebhookEvent =
  | { readonly kind: 'subscription'; readonly id: string; readonly customerId: string }
  | {
      readonly kind: 'invoice';
      readonly id: string;
      readonly customerId: string;
      readonly invoice: Invoice;
    }
  /** An event billing does not need; answered as received, so the provider stops sending it. */
  | { readonly kind: 'ignored'; readonly id: string; readonly type: string };

export interface PaymentProvider {
  /** Its key in billing's data, such as `stripe`: `^[a-z][a-z0-9-]{0,29}$`. */
  readonly name: string;
  /** The request header its webhook deliveries carry their signature in, such as `stripe-signature`. */
  readonly signatureHeader: string;
  /** Creates the tenant's customer at the provider and returns its id. */
  createCustomer(tenantId: string): Promise<string>;
  /** A hosted checkout page for a new subscription to the plan. */
  createCheckoutSession(request: CheckoutRequest): Promise<{ readonly url: string }>;
  /** A hosted page where the customer changes the payment method, sees invoices or cancels. */
  createPortalSession(customerId: string, returnUrl: string): Promise<{ readonly url: string }>;
  /** Ends the subscription at the end of its period (true), or keeps it renewing (false). */
  setCancelAtPeriodEnd(subscriptionId: string, cancel: boolean): Promise<void>;
  /**
   * The customer's current subscription: the one that is not ended, else the latest one; null when
   * the customer never had one.
   */
  readSubscription(customerId: string): Promise<ProviderSubscription | null>;
  /**
   * Verifies the delivery's signature over the exact bytes of its body and normalizes it. Throws
   * WebhookSignatureError when the signature is missing, wrong or too old.
   */
  parseWebhook(body: Uint8Array, signature: string | undefined): Promise<WebhookEvent>;
}

export class WebhookSignatureError extends Error {
  constructor(message = 'The webhook signature could not be verified.') {
    super(message);
    this.name = 'WebhookSignatureError';
  }
}
