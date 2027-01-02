// Use cases driven by the billing service's events (docs/adr/0037): a subscription that pays for a
// plan puts the tenant on it, and one that pays for none any more puts it back on the default plan.
// They run inside the consumer's transaction, which also records the event in the inbox, so each
// event is applied once; the version keeps a late event from undoing a newer one.
import { DEFAULT_PLAN, isPlanKey, type PlanKey } from '../domain/catalog.ts';
import { monthlyPeriodStart } from '../domain/usage.ts';
import {
  decidePlanAssignment,
  UnknownPlanError,
  type Decision,
  type PlanAssignment,
  type StoredUsage,
} from './entitlements.ts';
import type { Actor } from './events.ts';

/** Port: writes of one consumer transaction. The PostgreSQL adapter binds it to that transaction. */
export interface SubscriptionWriter {
  /**
   * Locks the tenant for the rest of the transaction and records `version` as the last applied
   * subscription change. False, and nothing is recorded, when this or a newer one was applied.
   */
  applyVersion(version: number): Promise<boolean>;
  /** Reads the tenant's usage in the period under that lock and writes what `decide` returns. */
  assignPlan(
    periodStart: string,
    decide: (current: StoredUsage) => Decision<PlanAssignment, PlanKey>,
  ): Promise<PlanAssignment>;
}

/** What entitlement needs of billing.subscription.changed.v1. */
export interface SubscriptionChange {
  /** The plan the subscription pays for; null for none. */
  readonly plan: string | null;
  readonly status: 'active' | 'past-due' | 'ended';
  readonly version: number;
  /** Who changed the subscription, and with it the plan; an event from before names nobody. */
  readonly actor?: Actor | undefined;
}

export interface SubscriptionUseCases {
  /** Applies the change unless a newer one was; 'stale' when it was. */
  subscriptionChanged(
    writer: SubscriptionWriter,
    change: SubscriptionChange,
    correlationId: string,
  ): Promise<PlanAssignment | 'stale'>;
}

/** The plan a subscription puts the tenant on: its own while it pays, the default plan after. */
export function planOfSubscription(change: SubscriptionChange): PlanKey {
  if (change.status === 'ended' || change.plan === null) return DEFAULT_PLAN;
  if (!isPlanKey(change.plan)) throw new UnknownPlanError(change.plan);
  return change.plan;
}

export function subscriptionUseCases(dependencies: {
  readonly clock: () => Date;
}): SubscriptionUseCases {
  return {
    async subscriptionChanged(writer, change, correlationId) {
      // Checked first: a plan this catalog lacks is a contract break to look at, not a skip.
      const plan = planOfSubscription(change);
      if (!(await writer.applyVersion(change.version))) return 'stale';
      const now = dependencies.clock();
      const periodStart = monthlyPeriodStart(now);
      return writer.assignPlan(periodStart, (current) =>
        decidePlanAssignment(current, plan, {
          actor: change.actor ?? { kind: 'system' },
          correlationId,
          now,
          periodStart,
        }),
      );
    },
  };
}
