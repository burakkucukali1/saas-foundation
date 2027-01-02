// Version 1 of the billing service's events (docs/adr/0037). It publishes them through its outbox
// under its own broker user; the tenant is the envelope's. A change that is not backwards compatible
// is a new version next to this one, never an edit of it.
import { z } from 'zod';
import { actorSchema } from './actor-v1.ts';
import { ENTITLEMENT_KEY } from './entitlement-v1.ts';

export const BILLING_EVENTS = {
  /**
   * The tenant's subscription with the payment provider changed: started, renewed, cancelled,
   * resumed, failed to renew or ended. It carries the state after the change, not the change.
   */
  subscriptionChanged: 'billing.subscription.changed.v1',
} as const;

/** What billing makes of the provider's status: the plan applies while `active` or `past-due`. */
export const SUBSCRIPTION_STATUS = ['active', 'past-due', 'ended'] as const;

export const subscriptionChangedPayload = z.strictObject({
  /**
   * The entitlement plan the subscription pays for; null when the tenant has no subscription that
   * pays for one any more, so the catalog's default plan applies.
   */
  plan: z.string().regex(ENTITLEMENT_KEY).nullable(),
  status: z.enum(SUBSCRIPTION_STATUS),
  /** True when the subscription ends at the end of the period it is paid for. */
  cancelAtPeriodEnd: z.boolean(),
  /** Counts up with each change of the tenant's subscription: a consumer applies only a newer one. */
  version: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  /**
   * Who changed it: the user who ended or resumed it here, else the system, since what people do on
   * the provider's pages reaches billing without a name. Added compatibly (docs/adr/0066); absent in
   * an event from before.
   */
  actor: actorSchema.optional(),
});

export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUS)[number];
export type SubscriptionChangedPayload = z.infer<typeof subscriptionChangedPayload>;
