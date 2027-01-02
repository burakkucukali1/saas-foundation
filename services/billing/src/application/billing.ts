// Application layer: use cases. They depend on the domain and on ports (interfaces) that the
// infrastructure implements; never on Express, pg, a provider's SDK or other adapters.
import {
  BILLING_PLAN_KEYS,
  BILLING_PLANS,
  hasChanged,
  isCurrent,
  returnUrl,
  type BillingPlan,
  type BillingPlanKey,
  type Invoice,
  type ProviderSubscription,
  type Subscription,
} from '../domain/billing.ts';
import { subscriptionChanged, type Actor, type OutgoingEvent } from './events.ts';
import type { PaymentProvider } from './provider.ts';

/** A webhook delivery to record in the inbox: the provider's event id, under one consumer name. */
export interface InboxMessage {
  readonly consumer: string;
  readonly eventId: string;
}

/** What a sync wants written in its transaction; nothing is written for an empty one. */
export interface SyncWrite {
  readonly subscription?: Subscription;
  readonly invoice?: Invoice;
  readonly events: readonly OutgoingEvent[];
}

/**
 * Port for billing's data. Two implementations: PostgreSQL (infrastructure) and in memory (tests).
 * Every method but tenantOfCustomer is scoped to one tenant (docs/adr/0010).
 */
export interface BillingStore {
  /**
   * The tenant whose customer this is at the provider; undefined for a customer billing never
   * created. The only read across tenants: a webhook names a customer, not a tenant.
   */
  tenantOfCustomer(provider: string, customerId: string): Promise<string | undefined>;
  customerOf(tenantId: string, provider: string): Promise<string | undefined>;
  /** Records the customer unless the tenant has one already; returns the tenant's customer. */
  addCustomer(tenantId: string, provider: string, customerId: string): Promise<string>;
  readSubscription(tenantId: string): Promise<Subscription | undefined>;
  /** Newest first. */
  listInvoices(tenantId: string, limit: number): Promise<readonly Invoice[]>;
  /**
   * Locks the tenant's billing for one transaction, so its syncs run one after another, each
   * reading the provider after the one before it wrote. Records `message` in the inbox first
   * ('duplicate', and nothing else happens, when it is there already), then calls `decide` with the
   * stored subscription and writes what it returns, events through the outbox, all in that
   * transaction.
   */
  sync(
    tenantId: string,
    provider: string,
    message: InboxMessage | undefined,
    decide: (current: Subscription | undefined) => Promise<SyncWrite>,
  ): Promise<'applied' | 'duplicate'>;
}

export interface BillingDependencies {
  readonly store: BillingStore;
  /** Undefined when no provider is configured: billing then only reads what it has. */
  readonly provider: PaymentProvider | undefined;
  /** The web app's origin, which every return URL starts with. */
  readonly webOrigin: string;
  readonly clock: () => Date;
}

export class BillingNotConfiguredError extends Error {
  constructor() {
    super('No payment provider is configured.');
    this.name = 'BillingNotConfiguredError';
  }
}

/** The tenant has a subscription that is not ended: change it in the provider's portal instead. */
export class SubscriptionExistsError extends Error {
  constructor() {
    super('The tenant has a subscription already.');
    this.name = 'SubscriptionExistsError';
  }
}

export class NoSubscriptionError extends Error {
  constructor() {
    super('The tenant has no current subscription.');
    this.name = 'NoSubscriptionError';
  }
}

export class NoCustomerError extends Error {
  constructor() {
    super('The tenant has never started a subscription.');
    this.name = 'NoCustomerError';
  }
}

export interface BillingOverview {
  /** The configured provider's name; null when none is. */
  readonly provider: string | null;
  readonly plans: readonly BillingPlan[];
  readonly subscription: Subscription | null;
}

export type WebhookOutcome = 'applied' | 'duplicate' | 'ignored' | 'unknown-customer';

/**
 * The declared return type of billingUseCases, not a port: there is one implementation, and the
 * HTTP tests use it. `tenantId` is the tenant the server resolved for the request, never a value it
 * has not checked.
 */
export interface BillingUseCases {
  getBilling(tenantId: string): Promise<BillingOverview>;
  listInvoices(tenantId: string, limit: number): Promise<readonly Invoice[]>;
  /** A hosted checkout page for a first (or, after one ended, a new) subscription. */
  startCheckout(
    tenantId: string,
    plan: BillingPlanKey,
    returnPath: string,
    correlationId: string,
  ): Promise<{ readonly url: string }>;
  openPortal(tenantId: string, returnPath: string): Promise<{ readonly url: string }>;
  /**
   * Cancels at the end of the period (true) or resumes (false) for `subject`, and returns the
   * subscription after.
   */
  setCancelAtPeriodEnd(
    tenantId: string,
    cancel: boolean,
    subject: string,
    correlationId: string,
  ): Promise<Subscription>;
  /** Handles a webhook delivery: verified, deduplicated, then the subscription is read again. */
  receiveWebhook(
    body: Uint8Array,
    signature: string | undefined,
    correlationId: string,
  ): Promise<WebhookOutcome>;
}

/** The inbox consumer of a provider's webhooks, such as `webhooks-stripe`. */
export function webhookConsumer(provider: string): string {
  return `webhooks-${provider}`;
}

/**
 * What billing holds when the provider knows no subscription of the customer any more (deleted
 * there): a stored one that is not ended yet ends, since nothing pays for it.
 */
function endedOrNone(current: Subscription | undefined): ProviderSubscription | undefined {
  if (current === undefined || current.status === 'ended') return undefined;
  return { ...current, status: 'ended', cancelAtPeriodEnd: false };
}

/** What a user asked for: to cancel at the end of the period (true) or to keep renewing (false). */
interface RenewalRequest {
  readonly subject: string;
  readonly cancel: boolean;
}

/**
 * Who made the change billing found at the provider: the user, when what they asked for is all that
 * changed. Anything else was only reported by the provider, and a name in the audit trail stays.
 */
function actorOf(
  request: RenewalRequest | undefined,
  before: Subscription | undefined,
  after: ProviderSubscription,
): Actor {
  const nothingElse =
    before?.externalId === after.externalId &&
    before.plan === after.plan &&
    before.status === after.status;
  return nothingElse &&
    before.cancelAtPeriodEnd !== after.cancelAtPeriodEnd &&
    request?.cancel === after.cancelAtPeriodEnd
    ? { kind: 'user', subject: request.subject }
    : { kind: 'system' };
}

export function billingUseCases(dependencies: BillingDependencies): BillingUseCases {
  const { store, webOrigin, clock } = dependencies;

  function configured(): PaymentProvider {
    if (dependencies.provider === undefined) throw new BillingNotConfiguredError();
    return dependencies.provider;
  }

  /**
   * Reads the customer's subscription from the provider under the tenant's lock and stores it; first
   * makes the change a user asked for, if any. The webhook of that change waits for the lock, so it
   * cannot be the one that records it.
   */
  function syncFrom(
    provider: PaymentProvider,
    tenantId: string,
    customerId: string,
    options: {
      message?: InboxMessage;
      invoice?: Invoice;
      request?: RenewalRequest;
      correlationId: string;
    },
  ): Promise<'applied' | 'duplicate'> {
    return store.sync(tenantId, provider.name, options.message, async (current) => {
      if (options.request !== undefined) {
        if (current === undefined || !isCurrent(current)) throw new NoSubscriptionError();
        await provider.setCancelAtPeriodEnd(current.externalId, options.request.cancel);
      }
      const read = (await provider.readSubscription(customerId)) ?? endedOrNone(current);
      const base = options.invoice === undefined ? {} : { invoice: options.invoice };
      if (read === undefined || !hasChanged(current, read)) return { ...base, events: [] };
      const subscription: Subscription = {
        ...read,
        provider: provider.name,
        version: (current?.version ?? 0) + 1,
      };
      return {
        ...base,
        subscription,
        events: [
          subscriptionChanged(
            subscription,
            actorOf(options.request, current, read),
            options.correlationId,
            clock(),
          ),
        ],
      };
    });
  }

  async function customerFor(provider: PaymentProvider, tenantId: string): Promise<string> {
    const known = await store.customerOf(tenantId, provider.name);
    if (known !== undefined) return known;
    // Two requests at once may both create one; the store keeps the first, the other stays unused.
    return store.addCustomer(tenantId, provider.name, await provider.createCustomer(tenantId));
  }

  return {
    async getBilling(tenantId) {
      return {
        provider: dependencies.provider?.name ?? null,
        plans: BILLING_PLAN_KEYS.map((key) => BILLING_PLANS[key]),
        subscription: (await store.readSubscription(tenantId)) ?? null,
      };
    },

    listInvoices: (tenantId, limit) => store.listInvoices(tenantId, limit),

    async startCheckout(tenantId, plan, returnPath, correlationId) {
      const provider = configured();
      const url = returnUrl(webOrigin, returnPath);
      const customerId = await customerFor(provider, tenantId);
      if (isCurrent(await store.readSubscription(tenantId))) {
        // A webhook may have been missed: the provider's word decides before a checkout is refused.
        await syncFrom(provider, tenantId, customerId, { correlationId });
        if (isCurrent(await store.readSubscription(tenantId))) throw new SubscriptionExistsError();
      }
      return provider.createCheckoutSession({
        customerId,
        tenantId,
        plan,
        successUrl: url,
        cancelUrl: url,
      });
    },

    async openPortal(tenantId, returnPath) {
      const provider = configured();
      const url = returnUrl(webOrigin, returnPath);
      const customerId = await store.customerOf(tenantId, provider.name);
      if (customerId === undefined) throw new NoCustomerError();
      return provider.createPortalSession(customerId, url);
    },

    async setCancelAtPeriodEnd(tenantId, cancel, subject, correlationId) {
      const provider = configured();
      const customerId = await store.customerOf(tenantId, provider.name);
      if (customerId === undefined) throw new NoSubscriptionError();
      await syncFrom(provider, tenantId, customerId, {
        request: { subject, cancel },
        correlationId,
      });
      const after = await store.readSubscription(tenantId);
      if (after === undefined) throw new NoSubscriptionError();
      return after;
    },

    async receiveWebhook(body, signature, correlationId) {
      const provider = configured();
      const event = await provider.parseWebhook(body, signature);
      if (event.kind === 'ignored') return 'ignored';
      const tenantId = await store.tenantOfCustomer(provider.name, event.customerId);
      if (tenantId === undefined) return 'unknown-customer';
      return syncFrom(provider, tenantId, event.customerId, {
        message: { consumer: webhookConsumer(provider.name), eventId: event.id },
        ...(event.kind === 'invoice' ? { invoice: event.invoice } : {}),
        correlationId,
      });
    },
  };
}
