// Events this service publishes: past-tense facts about its own data (docs/adr/0012, 0019). Their
// contract is version 1 in @workspace/contracts (entitlement-v1.ts), which consumers (audit,
// notifications) share. The application layer cannot import it (.dependency-cruiser.mjs), so these
// are copies, and test/contracts.test.ts keeps them equal. Each payload is parsed with its schema,
// so what is published always matches the contract.
import { z } from 'zod';

export const PLAN_CHANGED = 'entitlement.plan.changed.v1';
export const LIMIT_REACHED = 'entitlement.limit.reached.v1';

const key = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/);
const amount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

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

export const planChangedPayload = z.strictObject({
  plan: key,
  previousPlan: key,
  actor: actorSchema.optional(),
});

export const OPERATOR_ACTED = 'entitlement.operator.acted.v1';

/** What an operator did, and its Keycloak client (docs/adr/0038). */
export const operatorActedPayload = z.strictObject({
  action: z.enum(['plan.show', 'plan.change']),
  operator: subject,
});

export const limitReachedPayload = z.strictObject({
  meter: key,
  limit: amount,
  used: amount,
  periodStart: z.iso.date().optional(),
});

/** An event to publish together with the change it reports (through the outbox). */
export interface OutgoingEvent {
  readonly type: string;
  readonly payload: unknown;
  /** The request (or event) that caused it; consumers log it. */
  readonly correlationId: string;
  readonly occurredAt: Date;
}

export function planChanged(
  /** Every change names who made it; only events from before lack it. */
  change: z.input<typeof planChangedPayload> & { readonly actor: Actor },
  correlationId: string,
  occurredAt: Date,
): OutgoingEvent {
  const payload = planChangedPayload.parse(change);
  return { type: PLAN_CHANGED, payload, correlationId, occurredAt };
}

export function operatorActed(
  acted: z.input<typeof operatorActedPayload>,
  correlationId: string,
  occurredAt: Date,
): OutgoingEvent {
  const payload = operatorActedPayload.parse(acted);
  return { type: OPERATOR_ACTED, payload, correlationId, occurredAt };
}

export function limitReached(
  reached: z.input<typeof limitReachedPayload>,
  correlationId: string,
  occurredAt: Date,
): OutgoingEvent {
  const payload = limitReachedPayload.parse(reached);
  return { type: LIMIT_REACHED, payload, correlationId, occurredAt };
}
