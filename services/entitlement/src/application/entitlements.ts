// Application layer: use cases. They depend on the domain and on ports (interfaces) that the
// infrastructure implements; never on Express, pg or other adapters.
import {
  FEATURE_KEYS,
  isFeature,
  isMeter,
  isPlanKey,
  METER_KEYS,
  METERS,
  planOf,
  PLANS,
  type Feature,
  type Limit,
  type Meter,
  type MeterKind,
  type Plan,
  type PlanKey,
} from '../domain/catalog.ts';
import { consume, monthlyPeriodStart, planChangeReachedLimit } from '../domain/usage.ts';
import {
  limitReached,
  operatorActed,
  planChanged,
  type Actor,
  type OutgoingEvent,
} from './events.ts';

/** What the store holds for a tenant: its plan key (undefined: the default plan) and its usage. */
export interface StoredUsage {
  readonly planKey: string | undefined;
  /** Current members (the gauge kept from the tenancy service's events). */
  readonly members: number;
  /** Counter values of one period; a meter without a row has used nothing. */
  readonly counters: Readonly<Record<string, number>>;
}

/** What a decision inside a store transaction wants written (`value`, of type V), besides its result. */
export interface Decision<T, V> {
  readonly result: T;
  readonly write?: { readonly value: V; readonly events: readonly OutgoingEvent[] };
}

/**
 * Port for the entitlement data. Two implementations: PostgreSQL (infrastructure) and in memory
 * (tests). Every method is scoped to one tenant (docs/adr/0010). The two writing methods lock what
 * they change for their transaction and call `decide` inside it, so concurrent requests are applied
 * one after another and the domain rules, not SQL, decide (docs/adr/0019). A write and its events
 * commit together (transactional outbox, docs/adr/0012).
 */
export interface EntitlementStore {
  /** `record`: events written with the read, in its transaction (an operator's, docs/adr/0038). */
  read(
    tenantId: string,
    periodStart: string,
    record?: readonly OutgoingEvent[],
  ): Promise<StoredUsage>;
  /**
   * `write.value` is the counter's new value. The tenant's plan is read under a share lock, so a
   * plan change waits for the recording and the recording for a plan change.
   */
  recordUsage<T>(
    tenantId: string,
    counter: { readonly meter: string; readonly periodStart: string },
    decide: (state: {
      readonly planKey: string | undefined;
      readonly used: number;
    }) => Decision<T, number>,
  ): Promise<T>;
  /**
   * `write.value` is the new plan key. `decide` gets the tenant's usage in the period as well,
   * read under the same lock.
   */
  assignPlan<T>(
    tenantId: string,
    periodStart: string,
    decide: (current: StoredUsage) => Decision<T, PlanKey>,
  ): Promise<T>;
}

export interface EntitlementDependencies {
  readonly store: EntitlementStore;
  readonly clock: () => Date;
}

export class UnknownMeterError extends Error {
  constructor(meter: string) {
    super(`There is no meter ${meter}.`);
    this.name = 'UnknownMeterError';
  }
}

export class UnknownFeatureError extends Error {
  constructor(feature: string) {
    super(`There is no feature ${feature}.`);
    this.name = 'UnknownFeatureError';
  }
}

export class UnknownPlanError extends Error {
  constructor(plan: string) {
    super(`There is no plan ${plan}.`);
    this.name = 'UnknownPlanError';
  }
}

/** Usage of a gauge is observed, never recorded through the API. */
export class MeterNotRecordableError extends Error {
  constructor(meter: string) {
    super(`The meter ${meter} counts by itself; usage cannot be recorded for it.`);
    this.name = 'MeterNotRecordableError';
  }
}

/** The calling service does not measure this meter. */
export class NotTheRecorderError extends Error {
  constructor(meter: string) {
    super(`Another service records ${meter}.`);
    this.name = 'NotTheRecorderError';
  }
}

/** Nothing was recorded: all of the quantity would have gone past the plan's limit. */
export class LimitExceededError extends Error {
  readonly meter: string;
  readonly limit: number;
  readonly used: number;
  constructor(meter: string, limit: number, used: number) {
    super(`The plan allows ${String(limit)} of ${meter}; ${String(used)} are used.`);
    this.name = 'LimitExceededError';
    this.meter = meter;
    this.limit = limit;
    this.used = used;
  }
}

export interface MeterUsage {
  readonly meter: Meter;
  readonly kind: MeterKind;
  readonly limit: Limit;
  readonly used: number;
  /** The first day of the current period, for a counter. */
  readonly periodStart?: string;
}

export interface Entitlements {
  readonly plan: Plan;
  readonly features: readonly Feature[];
  readonly meters: readonly MeterUsage[];
}

export interface PlanAssignment {
  readonly plan: string;
  readonly previousPlan: string;
  /** False when the tenant was on that plan already (then nothing is published). */
  readonly changed: boolean;
}

/**
 * The declared return type of entitlementUseCases, not a port: there is one implementation, and
 * the HTTP tests use it. `tenantId` is the tenant the server resolved for the request, never a value
 * it has not checked.
 */
export interface EntitlementUseCases {
  getEntitlements(tenantId: string): Promise<Entitlements>;
  isFeatureEnabled(tenantId: string, feature: string): Promise<boolean>;
  /**
   * Adds `quantity` to the meter's counter of the current period if the plan's limit allows all of
   * it; publishes `entitlement.limit.reached.v1` when this reaches the limit. `service` is the
   * calling service, by its own identity: only the one that measures the meter may record
   * (NotTheRecorderError).
   */
  recordUsage(
    tenantId: string,
    meter: string,
    quantity: number,
    service: string,
    correlationId: string,
  ): Promise<MeterUsage>;
  /**
   * Puts the tenant on a plan of the catalog; publishes `entitlement.plan.changed.v1` when that is a
   * change, and `entitlement.limit.reached.v1` for each meter the new plan's limit leaves reached
   * that the old plan's did not (a downgrade below current usage). For src/cli.ts, never for
   * the tenant's own users.
   */
  assignPlan(tenantId: string, plan: string, correlationId: string): Promise<PlanAssignment>;
  /**
   * The operator's reads and changes (docs/adr/0038): as getEntitlements and assignPlan, with
   * `entitlement.operator.acted.v1` naming the operator's client written in the same transaction,
   * also when the plan stays the same.
   */
  getEntitlementsForOperator(
    tenantId: string,
    operator: string,
    correlationId: string,
  ): Promise<Entitlements>;
  assignPlanForOperator(
    tenantId: string,
    plan: string,
    operator: string,
    correlationId: string,
  ): Promise<PlanAssignment>;
}

/** Whoever runs src/cli.ts on the server: no account names them. */
const COMMAND_LINE: Actor = { kind: 'operator', operator: 'entitlement-cli' };

/** What a tenant's plan gives, and what of it is used in the period. */
function entitlementsOf(stored: StoredUsage, periodStart: string): Entitlements {
  const plan = planOf(stored.planKey);
  return {
    plan,
    features: FEATURE_KEYS.filter((feature) => plan.features.includes(feature)),
    meters: METER_KEYS.map((meter): MeterUsage => {
      const { kind } = METERS[meter];
      const limit = plan.limits[meter];
      return kind === 'gauge'
        ? { meter, kind, limit, used: stored.members }
        : { meter, kind, limit, used: stored.counters[meter] ?? 0, periodStart };
    }),
  };
}

export function entitlementUseCases(dependencies: EntitlementDependencies): EntitlementUseCases {
  const { store, clock } = dependencies;
  return {
    async getEntitlements(tenantId) {
      const periodStart = monthlyPeriodStart(clock());
      return entitlementsOf(await store.read(tenantId, periodStart), periodStart);
    },

    async getEntitlementsForOperator(tenantId, operator, correlationId) {
      const now = clock();
      const periodStart = monthlyPeriodStart(now);
      const acted = operatorActed({ action: 'plan.show', operator }, correlationId, now);
      return entitlementsOf(await store.read(tenantId, periodStart, [acted]), periodStart);
    },

    async assignPlanForOperator(tenantId, plan, operator, correlationId) {
      if (!isPlanKey(plan)) throw new UnknownPlanError(plan);
      const now = clock();
      const periodStart = monthlyPeriodStart(now);
      const acted = operatorActed({ action: 'plan.change', operator }, correlationId, now);
      return store.assignPlan(tenantId, periodStart, (stored) => {
        const actor: Actor = { kind: 'operator', operator };
        const decision = decidePlanAssignment(stored, plan, {
          actor,
          correlationId,
          now,
          periodStart,
        });
        // Unchanged, the plan is written as it is: the record of the action needs the write.
        return {
          result: decision.result,
          write: {
            value: decision.write?.value ?? plan,
            events: [...(decision.write?.events ?? []), acted],
          },
        };
      });
    },

    async isFeatureEnabled(tenantId, feature) {
      if (!isFeature(feature)) throw new UnknownFeatureError(feature);
      const stored = await store.read(tenantId, monthlyPeriodStart(clock()));
      return planOf(stored.planKey).features.includes(feature);
    },

    async recordUsage(tenantId, meter, quantity, service, correlationId) {
      if (!isMeter(meter)) throw new UnknownMeterError(meter);
      const definition = METERS[meter];
      if (definition.kind === 'gauge') throw new MeterNotRecordableError(meter);
      const { kind, recordedBy } = definition;
      if (service !== recordedBy) throw new NotTheRecorderError(meter);
      const now = clock();
      const periodStart = monthlyPeriodStart(now);
      return store.recordUsage(tenantId, { meter, periodStart }, ({ planKey, used }) => {
        const limit = planOf(planKey).limits[meter];
        const outcome = consume(used, quantity, limit);
        if (outcome.kind === 'exceeded') {
          throw new LimitExceededError(meter, outcome.limit, outcome.used);
        }
        const events =
          outcome.reachedLimit && limit !== null
            ? [limitReached({ meter, limit, used: outcome.used, periodStart }, correlationId, now)]
            : [];
        return {
          result: { meter, kind, limit, used: outcome.used, periodStart },
          write: { value: outcome.used, events },
        };
      });
    },

    async assignPlan(tenantId, plan, correlationId) {
      if (!isPlanKey(plan)) throw new UnknownPlanError(plan);
      const now = clock();
      const periodStart = monthlyPeriodStart(now);
      return store.assignPlan(tenantId, periodStart, (stored) =>
        decidePlanAssignment(stored, plan, {
          actor: COMMAND_LINE,
          correlationId,
          now,
          periodStart,
        }),
      );
    },
  };
}

/**
 * Puts a tenant on `plan`, given what it has now: the decision of every plan change, whether an
 * operator or billing asks for it (docs/adr/0019, 0037). Nobody is removed on a downgrade: a meter the
 * new plan's limit leaves reached is reported (`entitlement.limit.reached.v1`), and what the limit
 * guards (new members, for one) is refused from then on (docs/adr/0024).
 */
export function decidePlanAssignment(
  stored: StoredUsage,
  plan: PlanKey,
  context: {
    readonly actor: Actor;
    readonly correlationId: string;
    readonly now: Date;
    readonly periodStart: string;
  },
): Decision<PlanAssignment, PlanKey> {
  const { actor, correlationId, now, periodStart } = context;
  const before = planOf(stored.planKey);
  const previousPlan = before.key;
  // A tenant on a removed key is on the default plan; assigning that one stores it explicitly.
  if (stored.planKey === plan) return { result: { plan, previousPlan, changed: false } };
  const changed = previousPlan !== PLANS[plan].key;
  const events = changed
    ? [
        planChanged({ plan, previousPlan, actor }, correlationId, now),
        ...METER_KEYS.flatMap((meter) => {
          const { kind } = METERS[meter];
          const used = kind === 'gauge' ? stored.members : (stored.counters[meter] ?? 0);
          const limit = PLANS[plan].limits[meter];
          if (limit === null || !planChangeReachedLimit(used, before.limits[meter], limit)) {
            return [];
          }
          const reached =
            kind === 'gauge' ? { meter, limit, used } : { meter, limit, used, periodStart };
          return [limitReached(reached, correlationId, now)];
        }),
      ]
    : [];
  return { result: { plan, previousPlan, changed }, write: { value: plan, events } };
}
