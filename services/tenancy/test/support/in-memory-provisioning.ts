import {
  OwnerNotConfirmedError,
  SlugTakenError,
  type OwnerConfirmations,
  type ProvisioningStore,
  type SiloDatabases,
} from '../../src/application/provisioning.ts';
import type {
  ProvisioningRequest,
  ProvisioningSaga,
  ProvisioningStep,
  SagaState,
  TenantOrigin,
  TenantStatus,
} from '../../src/domain/provisioning.ts';
import type { Placement } from '../../src/domain/tenant.ts';

interface StoredSaga {
  tenantId: string;
  request: ProvisioningRequest;
  status: TenantStatus;
  state: SagaState;
  completedSteps: ProvisioningStep[];
  attempts: number;
  lastError: string | undefined;
}

/** What the store published, in order, as the outbox would. */
export type PublishedEvent =
  | { readonly type: 'member.added'; readonly tenantId: string; readonly subject: string }
  | { readonly type: 'member.removed'; readonly tenantId: string; readonly subject: string }
  | {
      readonly type: 'tenant.provisioned';
      readonly tenantId: string;
      readonly placement: Placement;
      readonly origin: TenantOrigin;
    };

/** In-memory ProvisioningStore: the registry, the sagas, the memberships and the outbox. */
export function inMemoryProvisioningStore(): ProvisioningStore & {
  readonly sagas: Map<string, StoredSaga>;
  readonly members: Set<string>;
  readonly published: PublishedEvent[];
  /** Slugs of tenants that exist without a saga (created before provisioning existed). */
  readonly unmanagedSlugs: Set<string>;
  readonly locked: Set<string>;
  /** How often lock() was called. */
  readonly lockCalls: { count: number };
  /** Makes the next activate() commit and then throw, as when the commit's answer is lost. */
  loseActivateAnswer: boolean;
  /** Makes beginCompensation() throw, as when the database is unreachable. */
  failBeginCompensation: boolean;
  sagaOf(slug: string): StoredSaga | undefined;
} {
  const sagas = new Map<string, StoredSaga>();
  const members = new Set<string>();
  const published: PublishedEvent[] = [];
  const unmanagedSlugs = new Set<string>();
  const locked = new Set<string>();
  const lockCalls = { count: 0 };
  let nextEvent = 0;

  function saga(tenantId: string): StoredSaga {
    const found = sagas.get(tenantId);
    if (found === undefined) throw new Error(`no saga for ${tenantId}`);
    return found;
  }
  function sagaOf(slug: string): StoredSaga | undefined {
    return [...sagas.values()].find((item) => item.request.slug === slug);
  }

  return {
    sagas,
    members,
    published,
    unmanagedSlugs,
    locked,
    lockCalls,
    loseActivateAnswer: false,
    failBeginCompensation: false,
    sagaOf,
    lock(slug) {
      lockCalls.count += 1;
      if (locked.has(slug)) return Promise.resolve(undefined);
      locked.add(slug);
      return Promise.resolve(() => {
        locked.delete(slug);
        return Promise.resolve();
      });
    },
    findBySlug(slug): Promise<ProvisioningSaga | undefined> {
      const found = sagaOf(slug);
      return Promise.resolve(found === undefined ? undefined : { ...found });
    },
    register(tenantId, request) {
      if (unmanagedSlugs.has(request.slug) || sagaOf(request.slug) !== undefined) {
        return Promise.reject(new SlugTakenError());
      }
      sagas.set(tenantId, {
        tenantId,
        request,
        status: 'provisioning',
        state: 'running',
        completedSteps: ['register'],
        attempts: 1,
        lastError: undefined,
      });
      return Promise.resolve();
    },
    restart(tenantId) {
      const item = saga(tenantId);
      if (item.status !== 'failed') {
        return Promise.reject(new Error('Only a failed tenant can be provisioned again.'));
      }
      Object.assign(item, {
        status: 'provisioning',
        state: 'running',
        completedSteps: ['register'],
        attempts: item.attempts + 1,
        lastError: undefined,
      });
      return Promise.resolve();
    },
    completeStep(tenantId, step) {
      const item = saga(tenantId);
      if (!item.completedSteps.includes(step)) item.completedSteps.push(step);
      return Promise.resolve();
    },
    beginCompensation(tenantId) {
      if (this.failBeginCompensation) {
        return Promise.reject(new Error('Connection terminated unexpectedly'));
      }
      const item = sagas.get(tenantId);
      if (item === undefined) return Promise.reject(new Error('The tenant does not exist.'));
      if (item.status === 'active') return Promise.resolve(false);
      item.state = 'compensating';
      return Promise.resolve(true);
    },
    addOwner(tenantId, subject) {
      members.add(`${tenantId}/${subject}`);
      published.push({ type: 'member.added', tenantId, subject });
      nextEvent += 1;
      return Promise.resolve(`event-${String(nextEvent)}`);
    },
    removeOwner(tenantId, subject) {
      members.delete(`${tenantId}/${subject}`);
      published.push({ type: 'member.removed', tenantId, subject });
      return Promise.resolve();
    },
    activate(tenantId, placement) {
      const item = saga(tenantId);
      if (item.status === 'active') return Promise.resolve();
      if (item.status !== 'provisioning') {
        return Promise.reject(new Error('The tenant is not being provisioned.'));
      }
      if (item.state !== 'running') {
        return Promise.reject(new Error('The provisioning saga is not running.'));
      }
      Object.assign(item, {
        status: 'active',
        state: 'completed',
        completedSteps: [...item.completedSteps, 'activate'],
      });
      published.push({
        type: 'tenant.provisioned',
        tenantId,
        placement,
        origin: item.request.origin ?? 'operator',
      });
      if (this.loseActivateAnswer) {
        this.loseActivateAnswer = false;
        return Promise.reject(new Error('Connection terminated unexpectedly'));
      }
      return Promise.resolve();
    },
    fail(tenantId, reason) {
      const item = sagas.get(tenantId);
      if (item !== undefined && item.status !== 'active') {
        Object.assign(item, {
          status: 'failed',
          state: 'failed',
          completedSteps: [],
          lastError: reason,
        });
      }
      return Promise.resolve();
    },
  };
}

/** In-memory silo databases: the tenants that have them. */
export function inMemorySiloDatabases(): SiloDatabases & {
  readonly tenants: Set<string>;
  readonly calls: string[];
  failDrop: boolean;
} {
  const tenants = new Set<string>();
  const calls: string[] = [];
  return {
    tenants,
    calls,
    failDrop: false,
    create(tenantId) {
      calls.push(`create ${tenantId}`);
      tenants.add(tenantId);
      return Promise.resolve([`fixture_${tenantId}`]);
    },
    drop(tenantId) {
      calls.push(`drop ${tenantId}`);
      if (this.failDrop) return Promise.reject(new Error('the database server is gone'));
      tenants.delete(tenantId);
      return Promise.resolve();
    },
  };
}

/** Confirms every request at once, or never (as if access were down). */
export function fakeConfirmations(): OwnerConfirmations & {
  answering: boolean;
  readonly confirmed: string[];
} {
  const confirmed: string[] = [];
  return {
    answering: true,
    confirmed,
    waitFor(requestId) {
      if (!this.answering) return Promise.reject(new OwnerNotConfirmedError(10));
      confirmed.push(requestId);
      return Promise.resolve();
    },
  };
}
