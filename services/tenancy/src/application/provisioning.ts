// Tenant provisioning as an orchestrated saga (docs/adr/0015). The orchestrator is the operator's
// CLI; the saga's state is in the tenancy database, so every run can see how far an earlier one got.
// Ports: the store (registry, saga state, outbox), the silo databases and the access service's
// confirmations. Each has one implementation in infrastructure and one fake in the tests.
import {
  isSameRequest,
  PROVISIONING_STEPS,
  remainingSteps,
  validateProvisioningRequest,
  type ProvisioningRequest,
  type ProvisioningSaga,
  type ProvisioningStep,
} from '../domain/provisioning.ts';
import type { Placement } from '../domain/tenant.ts';

/** Releases a lock taken by ProvisioningStore.lock. */
export type Release = () => Promise<void>;

/** Port: the tenant registry and the saga's state, in the tenancy database. */
export interface ProvisioningStore {
  /** Takes the slug's provisioning lock until released; undefined when another run holds it. */
  lock(slug: string): Promise<Release | undefined>;
  /** The provisioning of the tenant with this slug; undefined when no saga has that slug. */
  findBySlug(slug: string): Promise<ProvisioningSaga | undefined>;
  /**
   * The tenant (status provisioning) and its saga, with the step register done. Throws SlugTakenError
   * when the slug is in use, and writes nothing then.
   */
  register(tenantId: string, request: ProvisioningRequest, at: Date): Promise<void>;
  /** A failed saga runs again from the start: tenant provisioning, no step done, one more attempt. */
  restart(tenantId: string, at: Date): Promise<void>;
  completeStep(tenantId: string, step: ProvisioningStep, at: Date): Promise<void>;
  /**
   * Marks the saga compensating before anything is undone, in a transaction that locks the tenant.
   * Returns false, and changes nothing, when the tenant is active: then nothing may be undone.
   */
  beginCompensation(tenantId: string, at: Date): Promise<boolean>;
  /** The owner's membership and `tenancy.member.added.v1`; returns the event id the reply names. */
  addOwner(tenantId: string, subject: string, correlationId: string, at: Date): Promise<string>;
  /** Removes the membership and publishes `tenancy.member.removed.v1` (also when none existed). */
  removeOwner(tenantId: string, subject: string, correlationId: string, at: Date): Promise<void>;
  /**
   * In one transaction: the tenant active, the saga completed, `tenancy.tenant.provisioned.v1`.
   * Does nothing for a tenant that is active already; throws for one that is not being provisioned.
   */
  activate(tenantId: string, placement: Placement, correlationId: string, at: Date): Promise<void>;
  /**
   * The tenant failed and the saga too, with the reason; no step counts as done any more. Never
   * applies to an active tenant.
   */
  fail(tenantId: string, reason: string, at: Date): Promise<void>;
}

/** Port: the silo databases of the tenant-data services. Both methods can run again without harm. */
export interface SiloDatabases {
  /** Creates and migrates the tenant's database of every tenant-data service; returns their names. */
  create(tenantId: string): Promise<readonly string[]>;
  drop(tenantId: string): Promise<void>;
}

/** Port: the access service's answers to membership events. */
export interface OwnerConfirmations {
  /** Resolves when access confirms the event `requestId`; throws OwnerNotConfirmedError on timeout. */
  waitFor(requestId: string): Promise<void>;
}

export class SlugTakenError extends Error {
  constructor() {
    super('The slug is taken.');
    this.name = 'SlugTakenError';
  }
}

/** The slug belongs to another request or to a tenant that was not provisioned by this saga. */
export class ProvisioningConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProvisioningConflictError';
  }
}

export class ProvisioningInProgressError extends Error {
  constructor() {
    super('Another run is provisioning this slug. Try again when it has finished.');
    this.name = 'ProvisioningInProgressError';
  }
}

export class OwnerNotConfirmedError extends Error {
  constructor(timeoutMs: number) {
    super(
      `The access service did not confirm the owner within ${String(timeoutMs)} ms. Is it running?`,
    );
    this.name = 'OwnerNotConfirmedError';
  }
}

/**
 * The run failed. `rolledBack`: it was compensated, and the tenant is marked failed; running again
 * retries it. Otherwise the undo failed too or could not start, and the tenant, if it was
 * registered, stays `provisioning` until the same request runs again and finishes it. The message
 * names both failures, so it tells the two apart.
 */
export class ProvisioningFailedError extends Error {
  readonly tenantId: string;
  readonly rolledBack: boolean;
  constructor(tenantId: string, reason: unknown, undoFailure?: unknown) {
    const rolledBack = undoFailure === undefined;
    super(
      rolledBack
        ? `Provisioning failed and was rolled back: ${describe(reason)}`
        : `Provisioning failed and could not be rolled back: ${describe(reason)}. ` +
            `The rollback failed with ${describe(undoFailure)}. Run the same command again to finish it.`,
      { cause: rolledBack ? reason : new AggregateError([reason, undoFailure]) },
    );
    this.name = 'ProvisioningFailedError';
    this.tenantId = tenantId;
    this.rolledBack = rolledBack;
  }
}

/** For tests only: makes a step fail, to prove the compensation. */
export class InjectedFailure extends Error {
  constructor(step: ProvisioningStep) {
    super(`Injected failure at step ${step}.`);
    this.name = 'InjectedFailure';
  }
}

export type ProvisioningOutcome = 'created' | 'resumed' | 'retried' | 'existing';

export interface ProvisioningResult {
  readonly tenantId: string;
  readonly slug: string;
  readonly placement: Placement;
  readonly outcome: ProvisioningOutcome;
  /** The silo databases created or confirmed in this run (empty for pool tenants and `existing`). */
  readonly databases: readonly string[];
}

export interface ProvisioningDependencies {
  readonly store: ProvisioningStore;
  readonly silos: SiloDatabases;
  readonly confirmations: OwnerConfirmations;
  readonly clock: () => Date;
  readonly newId: () => string;
  /**
   * Tests only. The failure strikes at the end of the step's work, before the step is recorded, so
   * the compensation must undo a step that is half done. At `activate`, whose work and record are one
   * transaction, it strikes before that transaction.
   */
  readonly faults?: { readonly failAt?: ProvisioningStep };
}

/** The declared return type of provisioningUseCases, not a port: there is one implementation. */
export interface ProvisioningUseCases {
  /**
   * Provisions a tenant, or finishes or retries an earlier run with the same request. Throws
   * ProvisioningRuleError, ProvisioningConflictError, ProvisioningInProgressError, or
   * ProvisioningFailedError after compensating, or after trying to (`rolledBack` says which).
   */
  provision(request: ProvisioningRequest): Promise<ProvisioningResult>;
}

/** Whole: who prints or stores it redacts secrets first, which a cut could split, and then cuts. */
function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error';
}

export function provisioningUseCases(dependencies: ProvisioningDependencies): ProvisioningUseCases {
  const { store, silos, confirmations, clock, newId } = dependencies;
  const failAt = dependencies.faults?.failAt;

  function injectAt(step: ProvisioningStep): void {
    if (failAt === step) throw new InjectedFailure(step);
  }

  /** Runs one step; returns the silo databases it touched. */
  async function runStep(
    step: ProvisioningStep,
    tenantId: string,
    request: ProvisioningRequest,
    correlationId: string,
  ): Promise<readonly string[]> {
    switch (step) {
      case 'register':
        // Records itself: the tenant and the saga's state, with this step done.
        await store.register(tenantId, request, clock());
        injectAt(step);
        return [];
      case 'databases': {
        const databases = request.placement === 'silo' ? await silos.create(tenantId) : [];
        injectAt(step);
        return databases;
      }
      case 'owner': {
        const requestId = await store.addOwner(tenantId, request.owner, correlationId, clock());
        await confirmations.waitFor(requestId);
        injectAt(step);
        return [];
      }
      case 'activate':
        injectAt(step);
        await store.activate(tenantId, request.placement, correlationId, clock());
        return [];
    }
  }

  /**
   * Undoes the steps in reverse; each undo can run again without harm. The saga is compensating
   * meanwhile, so a run that comes after a failed undo finishes it instead of going forward.
   */
  async function compensate(
    steps: readonly ProvisioningStep[],
    tenantId: string,
    request: ProvisioningRequest,
    correlationId: string,
  ): Promise<void> {
    for (const step of [...steps].reverse()) {
      if (step === 'owner') {
        await store.removeOwner(tenantId, request.owner, correlationId, clock());
      } else if (step === 'databases' && request.placement === 'silo') {
        await silos.drop(tenantId);
      }
      // register: the tenant stays, marked failed, so the slug's history is kept.
      // activate: the pivot. Once it has committed nothing is compensated.
    }
  }

  /** Undoes `steps` and marks the tenant failed; when that fails, the saga stays compensating. */
  async function undo(
    steps: readonly ProvisioningStep[],
    tenantId: string,
    request: ProvisioningRequest,
    correlationId: string,
    reason: unknown,
  ): Promise<void> {
    try {
      await compensate(steps, tenantId, request, correlationId);
      await store.fail(tenantId, describe(reason), clock());
    } catch (compensationError) {
      throw new ProvisioningFailedError(tenantId, reason, compensationError);
    }
  }

  async function run(
    saga: Pick<ProvisioningSaga, 'tenantId' | 'request' | 'completedSteps'>,
    outcome: ProvisioningOutcome,
  ): Promise<ProvisioningResult> {
    const { tenantId, request } = saga;
    const correlationId = `provision-${newId()}`;
    const done: ProvisioningStep[] = [...saga.completedSteps];
    const databases: string[] = [];
    let current: ProvisioningStep | undefined;
    try {
      for (const step of remainingSteps(saga.completedSteps)) {
        current = step;
        databases.push(...(await runStep(step, tenantId, request, correlationId)));
        // register and activate record themselves, in their own transaction.
        if (step !== 'register' && step !== 'activate') {
          await store.completeStep(tenantId, step, clock());
        }
        done.push(step);
        current = undefined;
      }
    } catch (error) {
      // Nothing was written: the slug belongs to a tenant this run did not register.
      if (error instanceof SlugTakenError) {
        throw new ProvisioningConflictError('The slug is taken by another tenant.');
      }
      let compensating: boolean;
      try {
        compensating = await store.beginCompensation(tenantId, clock());
      } catch (checkError) {
        // Nothing was undone, and the saga is still running: a later run resumes it.
        throw new ProvisioningFailedError(tenantId, error, checkError);
      }
      // The activation committed although its answer was lost (a dropped connection): the tenant
      // is live, and undoing anything would break it.
      if (!compensating) {
        return { tenantId, slug: request.slug, placement: request.placement, outcome, databases };
      }
      await undo(
        current === undefined ? done : [...done, current],
        tenantId,
        request,
        correlationId,
        error,
      );
      throw new ProvisioningFailedError(tenantId, error);
    }
    return { tenantId, slug: request.slug, placement: request.placement, outcome, databases };
  }

  return {
    async provision(input) {
      const request = validateProvisioningRequest(input);
      const release = await store.lock(request.slug);
      if (release === undefined) throw new ProvisioningInProgressError();
      try {
        const existing = await store.findBySlug(request.slug);
        if (existing === undefined) {
          return await run({ tenantId: newId(), request, completedSteps: [] }, 'created');
        }
        if (!isSameRequest(existing.request, request)) {
          throw new ProvisioningConflictError(
            'The slug was provisioned with another name, owner or placement.',
          );
        }
        if (existing.status === 'active') {
          return {
            tenantId: existing.tenantId,
            slug: request.slug,
            placement: request.placement,
            outcome: 'existing',
            databases: [],
          };
        }
        if (existing.state === 'compensating') {
          // An earlier undo stopped half-way: finish it (every undo, since which ones ran is not
          // known), then retry from the start.
          await undo(
            PROVISIONING_STEPS,
            existing.tenantId,
            request,
            `provision-${newId()}`,
            new Error('An earlier run stopped while undoing.'),
          );
          await store.restart(existing.tenantId, clock());
          return await run({ ...existing, completedSteps: ['register'] }, 'retried');
        }
        if (existing.state === 'failed') {
          await store.restart(existing.tenantId, clock());
          return await run({ ...existing, completedSteps: ['register'] }, 'retried');
        }
        return await run(existing, 'resumed');
      } finally {
        await release();
      }
    },
  };
}
