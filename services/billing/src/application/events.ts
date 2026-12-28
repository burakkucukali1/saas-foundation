// Events this service publishes: past-tense facts about its own data (docs/adr/0012, 0037). Their
// contract is version 1 in @workspace/contracts (billing-v1.ts), which consumers (entitlement,
// audit) share. The application layer cannot import it (.dependency-cruiser.mjs), so these are
// copies, and test/contracts.test.ts keeps them equal. Each payload is parsed with its schema, so
// what is published always matches the contract.
import { z } from 'zod';
import { entitlementPlanOf, type Subscription } from '../domain/billing.ts';

export const SUBSCRIPTION_CHANGED = 'billing.subscription.changed.v1';

export const subscriptionChangedPayload = z.strictObject({
  plan: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,62}$/)
    .nullable(),
  status: z.enum(['active', 'past-due', 'ended']),
  cancelAtPeriodEnd: z.boolean(),
  version: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});

/** An event to publish together with the change it reports (through the outbox). */
export interface OutgoingEvent {
  readonly type: string;
  readonly payload: unknown;
  /** The request (or webhook) that caused it; consumers log it. */
  readonly correlationId: string;
  readonly occurredAt: Date;
}

export function subscriptionChanged(
  subscription: Subscription,
  correlationId: string,
  occurredAt: Date,
): OutgoingEvent {
  const payload = subscriptionChangedPayload.parse({
    plan: entitlementPlanOf(subscription),
    status: subscription.status,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    version: subscription.version,
  });
  return { type: SUBSCRIPTION_CHANGED, payload, correlationId, occurredAt };
}
