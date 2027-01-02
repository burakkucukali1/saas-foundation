// Version 1 of the entitlement service's events (docs/adr/0019). It publishes them through its outbox
// under its own broker user; the tenant is the envelope's. A change that is not backwards compatible
// is a new version next to this one, never an edit of it.
import { z } from 'zod';
import { subjectSchema } from './access-v1.ts';
import { actorSchema } from './actor-v1.ts';

/** A plan, feature or meter key of the entitlement service's catalog, such as `free` or `api-calls`. */
export const ENTITLEMENT_KEY = /^[a-z][a-z0-9-]{0,62}$/;

const key = z.string().regex(ENTITLEMENT_KEY);

export const ENTITLEMENT_EVENTS = {
  /** An operator, or a change of the subscription, put the tenant on another plan. */
  planChanged: 'entitlement.plan.changed.v1',
  /**
   * A meter of the tenant reached its limit: a counter within its period, or a gauge such as the
   * number of members. Sent once each time the usage crosses the limit from below.
   */
  limitReached: 'entitlement.limit.reached.v1',
  /**
   * An operator read or changed the tenant's plan (docs/adr/0038). A change publishes `planChanged`
   * as well, in the same transaction and with the same correlation id.
   */
  operatorActed: 'entitlement.operator.acted.v1',
} as const;

/** What an operator did in entitlement (docs/adr/0038). */
export const ENTITLEMENT_OPERATOR_ACTIONS = ['plan.show', 'plan.change'] as const;

export const entitlementOperatorActionPayload = z.strictObject({
  action: z.enum(ENTITLEMENT_OPERATOR_ACTIONS),
  /** The operator's Keycloak client, such as `operator-service`. */
  operator: subjectSchema,
});

export const planChangedPayload = z.strictObject({
  plan: key,
  /** The plan before; every tenant starts on the catalog's default plan. */
  previousPlan: key,
  /**
   * Who changed it: an operator, or whoever the subscription's change names. Added compatibly
   * (docs/adr/0066); absent in an event from before.
   */
  actor: actorSchema.optional(),
});

export const limitReachedPayload = z.strictObject({
  meter: key,
  limit: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  used: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  /** The first day of the counter's period (UTC), absent for a gauge. */
  periodStart: z.iso.date().optional(),
});

export type PlanChangedPayload = z.infer<typeof planChangedPayload>;
export type LimitReachedPayload = z.infer<typeof limitReachedPayload>;
export type EntitlementOperatorAction = (typeof ENTITLEMENT_OPERATOR_ACTIONS)[number];
export type EntitlementOperatorActionPayload = z.infer<typeof entitlementOperatorActionPayload>;
