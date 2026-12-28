import type { BillingStore, SyncWrite } from '../../src/application/billing.ts';
import type { OutgoingEvent } from '../../src/application/events.ts';
import type { Invoice, Subscription } from '../../src/domain/billing.ts';

export interface PublishedEvent extends OutgoingEvent {
  readonly tenantId: string;
}

/**
 * The BillingStore port in memory, for the use case and HTTP tests: syncs of one tenant run one
 * after another, as the PostgreSQL adapter's lock makes them, and `published` is the outbox. The
 * PostgreSQL adapter is tested against a real database in test-integration/.
 */
export function inMemoryBillingStore(): BillingStore & {
  readonly published: PublishedEvent[];
  readonly inbox: Set<string>;
  /** Replaces a stored subscription, as if written before (for tests of stale state). */
  put(tenantId: string, subscription: Subscription): void;
} {
  const customers = new Map<string, { tenantId: string; provider: string; id: string }>();
  const subscriptions = new Map<string, Subscription>();
  const invoices = new Map<string, Map<string, Invoice>>();
  const locks = new Map<string, Promise<unknown>>();
  const published: PublishedEvent[] = [];
  const inbox = new Set<string>();

  function customerOf(tenantId: string, provider: string): string | undefined {
    return [...customers.values()].find(
      (customer) => customer.tenantId === tenantId && customer.provider === provider,
    )?.id;
  }

  function write(tenantId: string, result: SyncWrite): void {
    if (result.subscription !== undefined) subscriptions.set(tenantId, result.subscription);
    if (result.invoice !== undefined) {
      const own = invoices.get(tenantId) ?? new Map<string, Invoice>();
      own.set(result.invoice.externalId, result.invoice);
      invoices.set(tenantId, own);
    }
    for (const event of result.events) published.push({ ...event, tenantId });
  }

  return {
    published,
    inbox,
    put: (tenantId, subscription) => subscriptions.set(tenantId, subscription),

    tenantOfCustomer: (provider, customerId) =>
      Promise.resolve(customers.get(`${provider}:${customerId}`)?.tenantId),

    customerOf: (tenantId, provider) => Promise.resolve(customerOf(tenantId, provider)),

    addCustomer(tenantId, provider, customerId) {
      const known = customerOf(tenantId, provider);
      if (known !== undefined) return Promise.resolve(known);
      customers.set(`${provider}:${customerId}`, { tenantId, provider, id: customerId });
      return Promise.resolve(customerId);
    },

    readSubscription: (tenantId) => Promise.resolve(subscriptions.get(tenantId)),

    listInvoices: (tenantId, limit) =>
      Promise.resolve(
        [...(invoices.get(tenantId)?.values() ?? [])]
          .sort((a, b) => b.issuedAt.getTime() - a.issuedAt.getTime())
          .slice(0, limit),
      ),

    sync(tenantId, provider, message, decide) {
      const run = async (): Promise<'applied' | 'duplicate'> => {
        if (customerOf(tenantId, provider) === undefined) {
          throw new Error('A sync needs the tenant’s customer.');
        }
        const key =
          message === undefined ? undefined : `${tenantId}:${message.consumer}:${message.eventId}`;
        if (key !== undefined && inbox.has(key)) return 'duplicate';
        // Recorded only with the write, as the inbox row commits or rolls back with it.
        const result = await decide(subscriptions.get(tenantId));
        if (key !== undefined) inbox.add(key);
        write(tenantId, result);
        return 'applied';
      };
      const previous = locks.get(tenantId) ?? Promise.resolve();
      const next = previous.then(run, run);
      locks.set(tenantId, next);
      return next;
    },
  };
}
