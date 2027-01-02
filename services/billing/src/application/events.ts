// Events this service publishes: past-tense facts about its own data (docs/adr/0012, 0037). Their
// contract is version 1 in @workspace/contracts (billing-v1.ts), which consumers (entitlement,
// audit) share. The application layer cannot import it (.dependency-cruiser.mjs), so these are
// copies, and test/contracts.test.ts keeps them equal. Each payload is parsed with its schema, so
// what is published always matches the contract.
import { z } from 'zod';
import { entitlementPlanOf, type Subscription } from '../domain/billing.ts';

export const SUBSCRIPTION_CHANGED = 'billing.subscription.changed.v1';

/** Who made a change (docs/adr/0066): a user, an operator, or nobody. */
const subject = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[\x21-\x7e]+$/, 'must be printable ASCII without spaces');
const actorSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('user'), subject }),
  z.strictObject({ kind: z.literal('operator'), operator: subject }),
  z.strictObject({ kind: z.literal('system') }),
]);
export type Actor = z.infer<typeof actorSchema>;

export const subscriptionChangedPayload = z.strictObject({
  plan: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,62}$/)
    .nullable(),
  status: z.enum(['active', 'past-due', 'ended']),
  cancelAtPeriodEnd: z.boolean(),
  version: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  actor: actorSchema.optional(),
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
  /** Every change names who made it; only events from before lack it. */
  actor: Actor,
  correlationId: string,
  occurredAt: Date,
): OutgoingEvent {
  const payload = subscriptionChangedPayload.parse({
    plan: entitlementPlanOf(subscription),
    status: subscription.status,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    version: subscription.version,
    actor,
  });
  return { type: SUBSCRIPTION_CHANGED, payload, correlationId, occurredAt };
}
