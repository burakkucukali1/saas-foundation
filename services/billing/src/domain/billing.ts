// The billing domain (docs/adr/0037): which plans can be bought, and what billing makes of a payment
// provider's subscription. Provider-neutral: every adapter maps its provider's objects to these.
// A copied product replaces the example plan with its own; each names a plan of the entitlement
// service's catalog, whose limits and features it buys.

/** A plan that can be bought, and the entitlement plan it puts the tenant on while it is paid. */
export interface BillingPlan {
  readonly key: string;
  readonly name: string;
  readonly entitlementPlan: string;
}

export const BILLING_PLANS = {
  team: { key: 'team', name: 'Team', entitlementPlan: 'team' },
} as const satisfies Readonly<Record<string, BillingPlan>>;

export type BillingPlanKey = keyof typeof BILLING_PLANS;

export const BILLING_PLAN_KEYS: readonly BillingPlanKey[] = Object.keys(BILLING_PLANS).filter(
  (key): key is BillingPlanKey => key in BILLING_PLANS,
);

export function isBillingPlan(value: string): value is BillingPlanKey {
  return Object.hasOwn(BILLING_PLANS, value);
}

/**
 * What billing makes of the provider's status. `active`: paid (a trial counts). `past-due`: a
 * renewal failed and the provider is still retrying; the plan stays until it gives up. `ended`:
 * cancelled, expired, never paid or paused; the tenant is back on the default plan.
 */
export type SubscriptionStatus = 'active' | 'past-due' | 'ended';

/** A subscription as an adapter reads it from its provider: the current state, not a change. */
export interface ProviderSubscription {
  readonly externalId: string;
  /** The plan its price pays for; null for a price of no plan of this catalog. */
  readonly plan: BillingPlanKey | null;
  readonly status: SubscriptionStatus;
  readonly cancelAtPeriodEnd: boolean;
  readonly currentPeriodEnd: Date | null;
}

/** The tenant's subscription as billing keeps it; `version` counts up with each change. */
export interface Subscription extends ProviderSubscription {
  readonly provider: string;
  readonly version: number;
}

export type InvoiceStatus = 'draft' | 'open' | 'paid' | 'uncollectible' | 'void';

export interface Invoice {
  readonly externalId: string;
  /** In the currency's minor unit (cents), as providers count. */
  readonly amount: number;
  /** ISO 4217, lower case. */
  readonly currency: string;
  readonly status: InvoiceStatus;
  readonly issuedAt: Date;
}

/** The entitlement plan the subscription pays for now; null when it pays for none. */
export function entitlementPlanOf(subscription: ProviderSubscription | undefined): string | null {
  if (subscription === undefined || subscription.status === 'ended') return null;
  return subscription.plan === null ? null : BILLING_PLANS[subscription.plan].entitlementPlan;
}

/** True when the subscription still pays for a plan, so a second one must not be started. */
export function isCurrent(subscription: ProviderSubscription | undefined): boolean {
  return subscription !== undefined && subscription.status !== 'ended';
}

/** True when anything a reader of the subscription sees differs. */
export function hasChanged(
  before: ProviderSubscription | undefined,
  after: ProviderSubscription,
): boolean {
  return (
    before?.externalId !== after.externalId ||
    before.plan !== after.plan ||
    before.status !== after.status ||
    before.cancelAtPeriodEnd !== after.cancelAtPeriodEnd ||
    before.currentPeriodEnd?.getTime() !== after.currentPeriodEnd?.getTime()
  );
}

/**
 * Where the provider's hosted pages send the browser back to: a tenant page of the web app, by path
 * only. The service puts the web app's configured origin in front, so no caller can make the
 * provider redirect anywhere else.
 */
export const RETURN_PATH = /^\/t\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\/billing)?$/;

export class BillingRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BillingRuleError';
  }
}

export function returnUrl(webOrigin: string, path: string): string {
  if (!RETURN_PATH.test(path)) throw new BillingRuleError('The return path is not a tenant page.');
  return new URL(path, webOrigin).toString();
}
