// The plan catalog (docs/adr/0019): which plans exist, what each one includes and how much of each
// meter it allows. Defined in code like the permission catalog, reviewed like code, and the same in
// every environment. A copied product replaces these example plans, features and meters with its
// own. Tenants only refer to a plan by key: a key removed from here leaves its tenants on the
// default plan, so never reuse a removed key for a different plan. Keys match ENTITLEMENT_KEY of
// @workspace/contracts (the tests check it), since events carry them.

/**
 * How a meter counts. A gauge is a current amount the service observes (members, from the tenancy
 * service's events); a counter adds up recorded usage within a calendar month (UTC) and starts again
 * at zero in the next one.
 */
export type MeterKind = 'gauge' | 'monthly';

/**
 * What is counted. `recordedBy` names the one service that measures a monthly meter and may record
 * its usage, by its own identity (docs/adr/0034, 0068). `gateway` is an example, like the meter: the
 * foundation has no such service, so nobody can record until a product names its own.
 */
export const METERS = {
  members: { kind: 'gauge', description: 'Members of the tenant' },
  'api-calls': {
    kind: 'monthly',
    description: 'API calls in the calendar month',
    recordedBy: 'gateway',
  },
} as const satisfies Readonly<
  Record<
    string,
    | { readonly kind: 'gauge'; readonly description: string }
    | { readonly kind: 'monthly'; readonly description: string; readonly recordedBy: string }
  >
>;

export type Meter = keyof typeof METERS;

/**
 * Features a plan may include. Information only until the service that owns a feature asks
 * (GET /tenants/{id}/features/{feature}): these examples are not enforced anywhere yet.
 */
export const FEATURES = {
  'custom-roles': 'Roles of its own, next to the system roles',
  'api-access': 'Programmatic access to the API',
} as const satisfies Readonly<Record<string, string>>;

export type Feature = keyof typeof FEATURES;

/** At most this much of a meter; `null` is unlimited. */
export type Limit = number | null;

export interface Plan {
  readonly key: string;
  readonly name: string;
  readonly features: readonly Feature[];
  /** Every meter has a limit in every plan; there is no implicit "unlimited". */
  readonly limits: Readonly<Record<Meter, Limit>>;
}

export const PLANS = {
  free: {
    key: 'free',
    name: 'Free',
    features: [],
    limits: { members: 3, 'api-calls': 1000 },
  },
  // One member only: a self-service tenant starts on it (docs/adr/0039), and an operator may assign
  // it. Buying `team` through billing replaces it; when that subscription ends, the tenant goes to
  // the default plan, not back to solo (docs/adr/0037).
  solo: {
    key: 'solo',
    name: 'Solo',
    features: [],
    limits: { members: 1, 'api-calls': 1000 },
  },
  // Bought through billing (its `team` plan).
  team: {
    key: 'team',
    name: 'Team',
    features: ['custom-roles', 'api-access'],
    limits: { members: 10, 'api-calls': 50_000 },
  },
  standard: {
    key: 'standard',
    name: 'Standard',
    features: ['custom-roles', 'api-access'],
    limits: { members: 25, 'api-calls': 100_000 },
  },
  enterprise: {
    key: 'enterprise',
    name: 'Enterprise',
    features: ['custom-roles', 'api-access'],
    limits: { members: null, 'api-calls': null },
  },
} as const satisfies Readonly<Record<string, Plan>>;

export type PlanKey = keyof typeof PLANS;

/**
 * Every tenant is on this plan until an operator or billing puts it on another, and returns to it
 * when billing reports that its subscription pays for none any more.
 */
export const DEFAULT_PLAN: PlanKey = 'free';

/**
 * A tenant a user made for themselves starts on this plan (docs/adr/0039): one member, so it cannot
 * invite anyone until it buys a plan through billing. A copied product picks its own.
 */
export const SELF_SERVICE_PLAN: PlanKey = 'solo';

export const PLAN_KEYS: readonly PlanKey[] = Object.keys(PLANS).filter(
  (key): key is PlanKey => key in PLANS,
);

export const METER_KEYS: readonly Meter[] = Object.keys(METERS).filter(
  (key): key is Meter => key in METERS,
);

export const FEATURE_KEYS: readonly Feature[] = Object.keys(FEATURES).filter(
  (key): key is Feature => key in FEATURES,
);

export function isPlanKey(value: string): value is PlanKey {
  return Object.hasOwn(PLANS, value);
}

export function isMeter(value: string): value is Meter {
  return Object.hasOwn(METERS, value);
}

export function isFeature(value: string): value is Feature {
  return Object.hasOwn(FEATURES, value);
}

/** The plan of a stored key; the default plan for none, or for a key the catalog no longer has. */
export function planOf(key: string | undefined): Plan {
  return key !== undefined && isPlanKey(key) ? PLANS[key] : PLANS[DEFAULT_PLAN];
}
