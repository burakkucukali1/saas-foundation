// Infrastructure layer: the BillingStore port on PostgreSQL. SQL with parameters only. Every query
// but the webhook's customer lookup runs in a tenant-scoped transaction (docs/adr/0010): row-level
// security limits it to that tenant even if a query forgot its tenant filter. Billing data is
// control-plane data: it stays in the service's own database for every tenant (docs/adr/0037).
import { createHash } from 'node:crypto';
import { withSettingsTransaction, withTenantTransaction } from '@workspace/db';
import { enqueueEvent, recordInInbox } from '@workspace/messaging';
import type pg from 'pg';
import { z } from 'zod';
import type { BillingStore, InboxMessage, SyncWrite } from '../application/billing.ts';
import { isBillingPlan, type Invoice, type Subscription } from '../domain/billing.ts';

/** Lets a transaction find the tenant of a provider's customer, and only that (the migration). */
export const WEBHOOK_RESOLVER_SETTING = 'app.webhook_resolver';

/** The namespace of the inbox ids of webhook deliveries (a fixed random UUID). */
const WEBHOOK_NAMESPACE = 'b5f3c0de-6f0e-4c55-9a43-7f2d4f1e9c21';

/**
 * A name-based UUID (version 5, RFC 9562) of a provider's event id: the inbox stores UUIDs, and a
 * provider's ids have their own form. The same event gives the same id in every delivery.
 */
export function inboxMessageId(provider: string, eventId: string): string {
  const namespace = Buffer.from(WEBHOOK_NAMESPACE.replaceAll('-', ''), 'hex');
  const hash = createHash('sha1')
    .update(namespace)
    .update(`${provider}:${eventId}`, 'utf8')
    .digest();
  const bytes = hash.subarray(0, 16);
  bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x50, 6);
  bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8);
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** bigint arrives as text; billing's numbers stay within JavaScript's safe integers. */
const safeInteger = z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

const subscriptionRow = z.object({
  provider: z.string(),
  external_id: z.string(),
  plan: z.string().nullable(),
  status: z.enum(['active', 'past-due', 'ended']),
  cancel_at_period_end: z.boolean(),
  current_period_end: z.date().nullable(),
  version: safeInteger,
});

const invoiceRow = z.object({
  external_id: z.string(),
  amount: safeInteger,
  currency: z.string(),
  status: z.enum(['draft', 'open', 'paid', 'uncollectible', 'void']),
  issued_at: z.date(),
});

function toSubscription(row: unknown): Subscription {
  const parsed = subscriptionRow.parse(row);
  return {
    provider: parsed.provider,
    externalId: parsed.external_id,
    // A plan the catalog no longer has pays for none.
    plan: parsed.plan !== null && isBillingPlan(parsed.plan) ? parsed.plan : null,
    status: parsed.status,
    cancelAtPeriodEnd: parsed.cancel_at_period_end,
    currentPeriodEnd: parsed.current_period_end,
    version: parsed.version,
  };
}

function toInvoice(row: unknown): Invoice {
  const parsed = invoiceRow.parse(row);
  return {
    externalId: parsed.external_id,
    amount: parsed.amount,
    currency: parsed.currency,
    status: parsed.status,
    issuedAt: parsed.issued_at,
  };
}

async function customerIn(
  client: pg.PoolClient,
  tenantId: string,
  provider: string,
  lock: boolean,
): Promise<string | undefined> {
  const { rows } = await client.query<{ external_id: string }>(
    `SELECT external_id FROM provider_refs
      WHERE tenant_id = $1 AND provider = $2 AND kind = 'customer'${lock ? ' FOR UPDATE' : ''}`,
    [tenantId, provider],
  );
  return rows[0]?.external_id;
}

async function selectSubscription(
  client: pg.PoolClient,
  tenantId: string,
): Promise<Subscription | undefined> {
  const { rows } = await client.query(
    `SELECT provider, external_id, plan, status, cancel_at_period_end, current_period_end, version
       FROM subscriptions WHERE tenant_id = $1`,
    [tenantId],
  );
  return rows[0] === undefined ? undefined : toSubscription(rows[0]);
}

/** How long a sync waits for the tenant's sync before it; a constant, never input. */
const SYNC_LOCK_TIMEOUT = '5s';

/** The SQL rank of an invoice status column: later statuses rank higher. Column names only. */
function invoiceStatusRank(column: 'EXCLUDED.status' | 'invoices.status'): string {
  return `(CASE ${column} WHEN 'draft' THEN 0 WHEN 'open' THEN 1 WHEN 'uncollectible' THEN 2 ELSE 3 END)`;
}

async function writeSync(
  client: pg.PoolClient,
  tenantId: string,
  provider: string,
  write: SyncWrite,
): Promise<void> {
  const { subscription, invoice } = write;
  if (subscription !== undefined) {
    await client.query(
      `INSERT INTO subscriptions (tenant_id, provider, external_id, plan, status,
                                  cancel_at_period_end, current_period_end, version)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (tenant_id) DO UPDATE SET
         provider = EXCLUDED.provider, external_id = EXCLUDED.external_id, plan = EXCLUDED.plan,
         status = EXCLUDED.status, cancel_at_period_end = EXCLUDED.cancel_at_period_end,
         current_period_end = EXCLUDED.current_period_end, version = EXCLUDED.version,
         updated_at = now()
       WHERE subscriptions.version < EXCLUDED.version`,
      [
        tenantId,
        subscription.provider,
        subscription.externalId,
        subscription.plan,
        subscription.status,
        subscription.cancelAtPeriodEnd,
        subscription.currentPeriodEnd,
        subscription.version,
      ],
    );
  }
  if (invoice !== undefined) {
    // Deliveries come in any order: an invoice's status only moves forward, so a late "open"
    // never undoes "paid". Draft, open, uncollectible, then paid or void.
    await client.query(
      `INSERT INTO invoices (tenant_id, provider, external_id, amount, currency, status, issued_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (tenant_id, provider, external_id) DO UPDATE SET
         amount = EXCLUDED.amount, currency = EXCLUDED.currency, status = EXCLUDED.status
       WHERE ${invoiceStatusRank('EXCLUDED.status')} > ${invoiceStatusRank('invoices.status')}`,
      [
        tenantId,
        provider,
        invoice.externalId,
        invoice.amount,
        invoice.currency,
        invoice.status,
        invoice.issuedAt,
      ],
    );
  }
  for (const event of write.events) await enqueueEvent(client, { ...event, tenantId });
}

export function postgresBillingStore(pool: pg.Pool): BillingStore {
  return {
    async tenantOfCustomer(providerName, customerId) {
      return withSettingsTransaction(pool, { [WEBHOOK_RESOLVER_SETTING]: 'on' }, async (client) => {
        const { rows } = await client.query<{ tenant_id: string }>(
          `SELECT tenant_id FROM provider_refs
            WHERE provider = $1 AND kind = 'customer' AND external_id = $2`,
          [providerName, customerId],
        );
        return rows[0]?.tenant_id;
      });
    },

    customerOf: (tenantId, providerName) =>
      withTenantTransaction(pool, tenantId, (client) =>
        customerIn(client, tenantId, providerName, false),
      ),

    addCustomer: (tenantId, providerName, customerId) =>
      withTenantTransaction(pool, tenantId, async (client) => {
        await client.query(
          // A second customer of the tenant is dropped (the first stays); a customer id of another
          // tenant is a unique violation, never dropped quietly.
          `INSERT INTO provider_refs (tenant_id, provider, kind, external_id)
           VALUES ($1, $2, 'customer', $3)
           ON CONFLICT (tenant_id, provider) WHERE kind = 'customer' DO NOTHING`,
          [tenantId, providerName, customerId],
        );
        const stored = await customerIn(client, tenantId, providerName, false);
        if (stored === undefined) throw new Error('The customer was not stored.');
        return stored;
      }),

    readSubscription: (tenantId) =>
      withTenantTransaction(pool, tenantId, (client) => selectSubscription(client, tenantId)),

    listInvoices: (tenantId, limit) =>
      withTenantTransaction(pool, tenantId, async (client) => {
        const { rows } = await client.query(
          `SELECT external_id, amount, currency, status, issued_at FROM invoices
            WHERE tenant_id = $1 ORDER BY issued_at DESC, external_id LIMIT $2`,
          [tenantId, limit],
        );
        return rows.map(toInvoice);
      }),

    sync: (tenantId, provider, message: InboxMessage | undefined, decide) =>
      withTenantTransaction(pool, tenantId, async (client) => {
        // The customer row's lock serializes the tenant's syncs; a sync waits for the one before,
        // but not for long: past SYNC_LOCK_TIMEOUT it fails, the webhook answers 500 and the
        // provider delivers again later, instead of connections piling up behind a slow provider.
        await client.query(`SET LOCAL lock_timeout = '${SYNC_LOCK_TIMEOUT}'`);
        const customer = await customerIn(client, tenantId, provider, true);
        if (customer === undefined) throw new Error('A sync needs the tenant’s customer.');
        if (message !== undefined) {
          const first = await recordInInbox(client, {
            tenantId,
            consumer: message.consumer,
            messageId: inboxMessageId(provider, message.eventId),
            // The consumer names the one provider these come from, whose ids are unique.
            eventType: 'webhook',
          });
          if (!first) return 'duplicate';
        }
        const write = await decide(await selectSubscription(client, tenantId));
        await writeSync(client, tenantId, provider, write);
        return 'applied';
      }),
  };
}
