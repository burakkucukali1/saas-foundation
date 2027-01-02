// A payment provider in memory (docs/adr/0037), for development and the end-to-end tests: it takes
// no money and keeps nothing after a restart. It behaves like a hosted provider where it matters to
// billing: payment happens on its own pages (src/presentation/http/fake-provider-pages.ts, served
// by this service at BILLING_PUBLIC_URL), and every change reaches billing as a signed webhook that
// goes through the same verification and deduplication as a real one. Refused in production
// (src/config.ts).
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { PaymentProvider, WebhookEvent } from '../../application/provider.ts';
import { WebhookSignatureError } from '../../application/provider.ts';
import {
  BILLING_PLANS,
  type BillingPlanKey,
  type Invoice,
  type ProviderSubscription,
} from '../../domain/billing.ts';

export const FAKE_PROVIDER = 'fake';
export const FAKE_SIGNATURE_HEADER = 'fake-signature';

/** The price of each plan at the fake provider, in cents: example figures. */
const PRICES: Readonly<Record<BillingPlanKey, { amount: number; currency: string }>> = {
  team: { amount: 1900, currency: 'eur' },
};

/** Deliveries older than this are refused, as providers do against replays. */
const TOLERANCE_SECONDS = 300;
/** A hosted page's link works this long, as a provider's session does; then it is forgotten. */
const SESSION_TTL_MS = 30 * 60 * 1000;
const PERIOD_MS = 30 * 24 * 60 * 60 * 1000;

interface FakeSubscription {
  id: string;
  plan: BillingPlanKey;
  status: 'active' | 'ended';
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: Date;
}

interface CheckoutSession {
  readonly customerId: string;
  readonly plan: BillingPlanKey;
  readonly successUrl: string;
  readonly cancelUrl: string;
  readonly createdAt: number;
  paid: boolean;
}

interface PortalSession {
  readonly customerId: string;
  readonly returnUrl: string;
  readonly createdAt: number;
}

/** A session of `sessions` that still works; expired ones are forgotten. */
function liveSession<S extends { readonly createdAt: number }>(
  sessions: Map<string, S>,
  id: string,
  now: number,
): S | undefined {
  for (const [key, session] of sessions) {
    if (now - session.createdAt > SESSION_TTL_MS) sessions.delete(key);
  }
  return sessions.get(id);
}

/** What a hosted page shows, and where it sends the browser next. */
export interface FakeCheckoutView {
  readonly planName: string;
  readonly amount: number;
  readonly currency: string;
  readonly cancelUrl: string;
}

export interface FakePaymentProvider extends PaymentProvider {
  /** Receives every webhook delivery; main.ts connects it to billing's webhook use case. */
  onWebhook(deliver: (body: Uint8Array, signature: string) => Promise<void>): void;
  checkout(sessionId: string): FakeCheckoutView | undefined;
  /** Pays the checkout session: starts the subscription and delivers its webhooks. */
  pay(sessionId: string): Promise<string | undefined>;
  portal(sessionId: string): { readonly returnUrl: string } | undefined;
  /** Ends the portal's customer's subscription at once and delivers the webhook. */
  endNow(sessionId: string): Promise<string | undefined>;
}

const delivery = z.object({
  id: z.string().min(1).max(255),
  type: z.string().min(1).max(100),
  customer: z.string().min(1).max(255),
  invoice: z
    .object({
      id: z.string().min(1).max(255),
      amount: z.number().int().nonnegative(),
      currency: z.string().regex(/^[a-z]{3}$/),
      status: z.enum(['draft', 'open', 'paid', 'uncollectible', 'void']),
      issuedAt: z.iso.datetime(),
    })
    .optional(),
});

const CUSTOMER_PREFIX = 'cus_fake_';

/** Refuses an id the fake never created, as a provider answers an unknown customer. */
function customer(id: string): void {
  if (!id.startsWith(CUSTOMER_PREFIX)) throw new Error('There is no such customer.');
}

function sign(secret: Buffer, timestamp: number, body: Uint8Array): string {
  return createHmac('sha256', secret)
    .update(`${String(timestamp)}.`)
    .update(body)
    .digest('hex');
}

/** The signature header of a delivery: `t=<unix seconds>,v1=<HMAC-SHA256 of "t." and the body>`. */
export function fakeSignature(secret: Buffer, signedAt: Date, body: Uint8Array): string {
  const timestamp = Math.floor(signedAt.getTime() / 1000);
  return `t=${String(timestamp)},v1=${sign(secret, timestamp, body)}`;
}

function verify(
  secret: Buffer,
  body: Uint8Array,
  header: string | undefined,
  nowSeconds: number,
): void {
  const match = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(header ?? '');
  if (match?.[1] === undefined || match[2] === undefined) throw new WebhookSignatureError();
  const timestamp = Number(match[1]);
  if (Math.abs(nowSeconds - timestamp) > TOLERANCE_SECONDS) throw new WebhookSignatureError();
  const expected = Buffer.from(sign(secret, timestamp, body), 'hex');
  if (!timingSafeEqual(expected, Buffer.from(match[2], 'hex'))) throw new WebhookSignatureError();
}

export function fakePaymentProvider(options: {
  readonly publicUrl: string;
  readonly clock: () => Date;
  /** The signing secret; a new random one by default, so nothing outside the process can sign. */
  readonly secret?: Buffer;
}): FakePaymentProvider {
  const { publicUrl, clock } = options;
  const secret = options.secret ?? randomBytes(32);
  // Customers are only their ids: one created before a restart is still a customer, without
  // subscriptions, so billing learns that what it holds is no longer paid for.
  const subscriptions = new Map<string, FakeSubscription[]>();
  const checkouts = new Map<string, CheckoutSession>();
  const portals = new Map<string, PortalSession>();
  let deliver: ((body: Uint8Array, signature: string) => Promise<void>) | undefined;

  async function send(event: z.input<typeof delivery>): Promise<void> {
    const body = Buffer.from(JSON.stringify(event), 'utf8');
    await deliver?.(body, fakeSignature(secret, clock(), body));
  }

  function current(customerId: string): FakeSubscription | undefined {
    const all = subscriptions.get(customerId) ?? [];
    return all.find((subscription) => subscription.status !== 'ended') ?? all.at(-1);
  }

  return {
    name: FAKE_PROVIDER,
    signatureHeader: FAKE_SIGNATURE_HEADER,

    onWebhook(handler) {
      deliver = handler;
    },

    async createCustomer() {
      return Promise.resolve(`${CUSTOMER_PREFIX}${randomUUID()}`);
    },

    async createCheckoutSession(request) {
      customer(request.customerId);
      const id = randomUUID();
      checkouts.set(id, { ...request, createdAt: clock().getTime(), paid: false });
      return Promise.resolve({ url: `${publicUrl}/fake-provider/checkout/${id}` });
    },

    async createPortalSession(customerId, returnUrl) {
      customer(customerId);
      const id = randomUUID();
      portals.set(id, { customerId, returnUrl, createdAt: clock().getTime() });
      return Promise.resolve({ url: `${publicUrl}/fake-provider/portal/${id}` });
    },

    async setCancelAtPeriodEnd(subscriptionId, cancel) {
      const found = [...subscriptions.entries()].find(([, all]) =>
        all.some((subscription) => subscription.id === subscriptionId),
      );
      const subscription = found?.[1].find((candidate) => candidate.id === subscriptionId);
      if (found === undefined || subscription === undefined || subscription.status === 'ended') {
        throw new Error('There is no such current subscription.');
      }
      subscription.cancelAtPeriodEnd = cancel;
      // As a real provider: the answer does not wait for the webhook, which billing takes only once
      // it has recorded the change itself. A delivery that fails is not repeated; billing knows.
      setImmediate(() => {
        send({
          id: `evt_${randomUUID()}`,
          type: 'subscription.updated',
          customer: found[0],
        }).catch(() => undefined);
      });
      return Promise.resolve();
    },

    async readSubscription(customerId): Promise<ProviderSubscription | null> {
      const subscription = current(customerId);
      if (subscription === undefined) return Promise.resolve(null);
      return Promise.resolve({
        externalId: subscription.id,
        plan: subscription.plan,
        status: subscription.status,
        cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
        currentPeriodEnd: subscription.currentPeriodEnd,
      });
    },

    async parseWebhook(body, signature): Promise<WebhookEvent> {
      verify(secret, body, signature, Math.floor(clock().getTime() / 1000));
      const event = delivery.parse(JSON.parse(Buffer.from(body).toString('utf8')));
      if (event.invoice !== undefined) {
        const invoice: Invoice = {
          externalId: event.invoice.id,
          amount: event.invoice.amount,
          currency: event.invoice.currency,
          status: event.invoice.status,
          issuedAt: new Date(event.invoice.issuedAt),
        };
        return Promise.resolve({
          kind: 'invoice',
          id: event.id,
          customerId: event.customer,
          invoice,
        });
      }
      if (event.type.startsWith('subscription.')) {
        return Promise.resolve({ kind: 'subscription', id: event.id, customerId: event.customer });
      }
      return Promise.resolve({ kind: 'ignored', id: event.id, type: event.type });
    },

    checkout(sessionId) {
      const session = liveSession(checkouts, sessionId, clock().getTime());
      if (session === undefined || session.paid) return undefined;
      return {
        planName: BILLING_PLANS[session.plan].name,
        ...PRICES[session.plan],
        cancelUrl: session.cancelUrl,
      };
    },

    async pay(sessionId) {
      const session = liveSession(checkouts, sessionId, clock().getTime());
      if (session === undefined || session.paid) return undefined;
      session.paid = true;
      const now = clock();
      const subscription: FakeSubscription = {
        id: `sub_fake_${randomUUID()}`,
        plan: session.plan,
        status: 'active',
        cancelAtPeriodEnd: false,
        currentPeriodEnd: new Date(now.getTime() + PERIOD_MS),
      };
      subscriptions.set(session.customerId, [
        ...(subscriptions.get(session.customerId) ?? []),
        subscription,
      ]);
      const customer = session.customerId;
      await send({ id: `evt_${randomUUID()}`, type: 'subscription.created', customer });
      await send({
        id: `evt_${randomUUID()}`,
        type: 'invoice.paid',
        customer,
        invoice: {
          id: `in_fake_${randomUUID()}`,
          ...PRICES[session.plan],
          status: 'paid',
          issuedAt: now.toISOString(),
        },
      });
      return session.successUrl;
    },

    portal(sessionId) {
      const session = liveSession(portals, sessionId, clock().getTime());
      return session === undefined ? undefined : { returnUrl: session.returnUrl };
    },

    async endNow(sessionId) {
      const session = liveSession(portals, sessionId, clock().getTime());
      if (session === undefined) return undefined;
      // Used once: the link ends nothing more.
      portals.delete(sessionId);
      const subscription = current(session.customerId);
      if (subscription !== undefined && subscription.status !== 'ended') {
        subscription.status = 'ended';
        subscription.cancelAtPeriodEnd = false;
      }
      // Also with nothing to end: billing then reads the customer again, and a subscription it
      // still holds from before a restart of the fake ends too.
      await send({
        id: `evt_${randomUUID()}`,
        type: 'subscription.deleted',
        customer: session.customerId,
      });
      return session.returnUrl;
    },
  };
}
