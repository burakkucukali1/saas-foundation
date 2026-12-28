import type { Billing } from './tenant-schemas.ts';

// What the billing panel shows, from the billing service's answer. Display only: which plans can be
// bought, and whether the subscription can be cancelled, the billing service decides again.

/** A subscription that still runs: one that ended is history, and the tenant may buy again. */
export interface CurrentSubscription {
  /** The plan's name from the billing service; undefined for a price of no plan it knows. */
  readonly planName: string | undefined;
  readonly status: string;
  readonly cancelAtPeriodEnd: boolean;
  readonly periodEnd: Date | undefined;
}

export interface BillingView {
  /** Whether a payment provider is set up; without one nothing can be bought or managed. */
  readonly configured: boolean;
  readonly current: CurrentSubscription | undefined;
  /** The plans to offer: all of them without a running subscription, none with one. */
  readonly buyable: readonly { readonly key: string; readonly name: string }[];
}

export function billingView(billing: Billing): BillingView {
  const subscription = billing.subscription;
  const current =
    subscription === null || subscription.status === 'ended'
      ? undefined
      : {
          planName: billing.plans.find((plan) => plan.key === subscription.plan)?.name,
          status: subscription.status,
          cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
          periodEnd:
            subscription.currentPeriodEnd === null
              ? undefined
              : new Date(subscription.currentPeriodEnd),
        };
  return {
    configured: billing.provider !== null,
    current,
    buyable: current === undefined && billing.provider !== null ? billing.plans : [],
  };
}
