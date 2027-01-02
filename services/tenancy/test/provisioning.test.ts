import { describe, expect, it } from 'vitest';
import {
  InjectedFailure,
  OwnerNotConfirmedError,
  ProvisioningConflictError,
  ProvisioningFailedError,
  ProvisioningInProgressError,
  provisioningUseCases,
  type ProvisioningDependencies,
} from '../src/application/provisioning.ts';
import {
  PROVISIONING_STEPS,
  ProvisioningRuleError,
  type ProvisioningRequest,
  type ProvisioningStep,
} from '../src/domain/provisioning.ts';
import {
  fakeConfirmations,
  inMemoryProvisioningStore,
  inMemorySiloDatabases,
} from './support/in-memory-provisioning.ts';

// Fictional tenant and owner.
const POOL_REQUEST: ProvisioningRequest = {
  slug: 'harbor-lights',
  name: 'Harbor Lights',
  owner: 'f1f1f1f1-0000-4000-8000-0000000000f1',
  placement: 'pool',
};
const SILO_REQUEST: ProvisioningRequest = {
  ...POOL_REQUEST,
  slug: 'quiet-pine',
  placement: 'silo',
};

function setup(faults?: ProvisioningDependencies['faults']) {
  const store = inMemoryProvisioningStore();
  const silos = inMemorySiloDatabases();
  const confirmations = fakeConfirmations();
  let ids = 0;
  const provisioning = provisioningUseCases({
    store,
    silos,
    confirmations,
    clock: () => new Date('2026-12-01T09:00:00Z'),
    newId: () => {
      ids += 1;
      return `00000000-0000-4000-8000-${String(ids).padStart(12, '0')}`;
    },
    ...(faults === undefined ? {} : { faults }),
  });
  return { store, silos, confirmations, provisioning };
}

async function failure(promise: Promise<unknown>): Promise<ProvisioningFailedError> {
  const error: unknown = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof ProvisioningFailedError))
    throw new Error('expected a failed provisioning');
  return error;
}

describe('provisioning a tenant', () => {
  it('creates an active pool tenant, with an owner the access service confirmed', async () => {
    const { store, silos, confirmations, provisioning } = setup();
    const result = await provisioning.provision(POOL_REQUEST);

    expect(result).toMatchObject({ slug: 'harbor-lights', placement: 'pool', outcome: 'created' });
    expect(result.databases).toEqual([]);
    const saga = store.sagaOf('harbor-lights');
    expect(saga).toMatchObject({ status: 'active', state: 'completed', attempts: 1 });
    expect(saga?.completedSteps).toEqual([...PROVISIONING_STEPS]);
    expect(store.members).toEqual(new Set([`${result.tenantId}/${POOL_REQUEST.owner}`]));
    expect(confirmations.confirmed).toEqual(['event-1']);
    expect(silos.calls).toEqual([]);
    expect(store.published).toEqual([
      { type: 'member.added', tenantId: result.tenantId, subject: POOL_REQUEST.owner },
      {
        type: 'tenant.provisioned',
        tenantId: result.tenantId,
        placement: 'pool',
        origin: 'operator',
      },
    ]);
    expect(store.locked.size).toBe(0);
  });

  it('keeps how a tenant came to be when a later run, from the CLI, finishes it', async () => {
    const { store, confirmations, provisioning } = setup();
    const request: ProvisioningRequest = { ...POOL_REQUEST, origin: 'self-service' };
    confirmations.answering = false;
    await failure(provisioning.provision(request));
    confirmations.answering = true;

    // The operator's CLI names no origin.
    const result = await provisioning.provision(POOL_REQUEST);

    expect(result.outcome).toBe('retried');
    expect(store.published.at(-1)).toEqual({
      type: 'tenant.provisioned',
      tenantId: result.tenantId,
      placement: 'pool',
      origin: 'self-service',
    });
  });

  it("creates a silo tenant's databases before anything is published about it", async () => {
    const { store, silos, provisioning } = setup();
    const result = await provisioning.provision(SILO_REQUEST);

    expect(result.databases).toEqual([`fixture_${result.tenantId}`]);
    expect(silos.tenants).toEqual(new Set([result.tenantId]));
    expect(store.sagaOf('quiet-pine')).toMatchObject({ status: 'active' });
    expect(store.published.at(-1)).toEqual({
      type: 'tenant.provisioned',
      tenantId: result.tenantId,
      placement: 'silo',
      origin: 'operator',
    });
  });

  it('refuses an invalid request before taking any lock or writing anything', async () => {
    const { store, provisioning } = setup();
    await expect(provisioning.provision({ ...POOL_REQUEST, slug: 'No_Caps' })).rejects.toThrow(
      ProvisioningRuleError,
    );
    await expect(provisioning.provision({ ...POOL_REQUEST, name: '   ' })).rejects.toThrow(
      ProvisioningRuleError,
    );
    await expect(provisioning.provision({ ...POOL_REQUEST, owner: '' })).rejects.toThrow(
      ProvisioningRuleError,
    );
    expect(store.sagas.size).toBe(0);
    expect(store.lockCalls.count).toBe(0);
  });
});

describe('a failure during provisioning', () => {
  it.each(PROVISIONING_STEPS)(
    'at step %s is compensated, and the tenant is marked failed',
    async (step: ProvisioningStep) => {
      const { store, silos, provisioning } = setup({ failAt: step });
      const error = await failure(provisioning.provision(SILO_REQUEST));

      expect(error.cause).toBeInstanceOf(InjectedFailure);
      expect(error.message).toContain(`Injected failure at step ${step}`);
      const saga = store.sagaOf('quiet-pine');
      expect(saga).toMatchObject({ status: 'failed', state: 'failed', completedSteps: [] });
      expect(saga?.lastError).toBe(`InjectedFailure: Injected failure at step ${step}.`);
      // Nothing is left: no silo database, no membership, and no tenant.provisioned event.
      expect(silos.tenants.size).toBe(0);
      expect(store.members.size).toBe(0);
      expect(store.published.map((event) => event.type)).not.toContain('tenant.provisioned');
      const added = store.published.filter((event) => event.type === 'member.added').length;
      const removed = store.published.filter((event) => event.type === 'member.removed').length;
      expect(removed).toBe(added);
      expect(store.locked.size).toBe(0);
    },
  );

  it.each(PROVISIONING_STEPS)(
    'at step %s of a pool tenant is compensated without touching any database',
    async (step: ProvisioningStep) => {
      const { store, silos, provisioning } = setup({ failAt: step });
      await failure(provisioning.provision(POOL_REQUEST));
      expect(store.sagaOf('harbor-lights')).toMatchObject({ status: 'failed' });
      expect(silos.calls).toEqual([]);
      expect(store.members.size).toBe(0);
    },
  );

  it('keeps a tenant whose activation committed although its answer was lost', async () => {
    const { store, silos, provisioning } = setup();
    store.loseActivateAnswer = true;
    const result = await provisioning.provision(SILO_REQUEST);
    expect(result).toMatchObject({ outcome: 'created' });
    expect(store.sagaOf('quiet-pine')).toMatchObject({ status: 'active', state: 'completed' });
    expect(silos.tenants).toEqual(new Set([result.tenantId]));
    expect(store.published.map((event) => event.type)).toEqual([
      'member.added',
      'tenant.provisioned',
    ]);
  });

  it('undoes the steps in reverse order: the membership before the silo databases', async () => {
    const { store, silos, provisioning } = setup({ failAt: 'activate' });
    await failure(provisioning.provision(SILO_REQUEST));
    const tenantId = store.sagaOf('quiet-pine')?.tenantId ?? '';
    expect(store.published.map((event) => event.type)).toEqual(['member.added', 'member.removed']);
    expect(silos.calls).toEqual([`create ${tenantId}`, `drop ${tenantId}`]);
  });

  it('is compensated when the access service does not confirm the owner', async () => {
    const { store, confirmations, provisioning } = setup();
    confirmations.answering = false;
    const error = await failure(provisioning.provision(POOL_REQUEST));
    expect(error.rolledBack).toBe(true);
    expect(error.message).toMatch(
      /^Provisioning failed and was rolled back: OwnerNotConfirmedError: /,
    );
    expect(error.cause).toBeInstanceOf(OwnerNotConfirmedError);
    expect(store.sagaOf('harbor-lights')).toMatchObject({ status: 'failed' });
    expect(store.published.map((event) => event.type)).toEqual(['member.added', 'member.removed']);
  });

  it('leaves the saga compensating when the undo fails too, so a later run finishes it', async () => {
    const { store, silos, provisioning } = setup({ failAt: 'databases' });
    silos.failDrop = true;
    const error = await failure(provisioning.provision(SILO_REQUEST));
    expect(error.rolledBack).toBe(false);
    expect(error.cause).toBeInstanceOf(AggregateError);
    // Both failures in the message: without the second, nobody could say why the undo stopped.
    expect(error.message).toMatch(
      /^Provisioning failed and could not be rolled back: InjectedFailure: .* The rollback failed with Error: /,
    );
    expect(store.sagaOf('quiet-pine')).toMatchObject({
      status: 'provisioning',
      state: 'compensating',
    });
  });

  it('never goes forward after an undo that failed half-way: it finishes the undo, then retries', async () => {
    const { store, silos, confirmations, provisioning } = setup({ failAt: 'activate' });
    silos.failDrop = true;
    await failure(provisioning.provision(SILO_REQUEST));
    // The owner was taken away before the drop failed, while the steps still count as done.
    expect(store.sagaOf('quiet-pine')).toMatchObject({
      state: 'compensating',
      completedSteps: ['register', 'databases', 'owner'],
    });
    expect(store.members.size).toBe(0);

    silos.failDrop = false;
    const tenantId = store.sagaOf('quiet-pine')?.tenantId ?? '';
    const retried = await provisioningUseCases({
      store,
      silos,
      confirmations,
      clock: () => new Date('2026-12-01T10:00:00Z'),
      newId: () => '00000000-0000-4000-8000-0000000000aa',
    }).provision(SILO_REQUEST);
    expect(retried).toMatchObject({ tenantId, outcome: 'retried' });
    expect(store.sagaOf('quiet-pine')).toMatchObject({ status: 'active', attempts: 2 });
    expect(store.members).toEqual(new Set([`${tenantId}/${SILO_REQUEST.owner}`]));
    // The silo was dropped by the finished undo and created again by the retry.
    expect(silos.calls).toEqual([
      `create ${tenantId}`,
      `drop ${tenantId}`,
      `drop ${tenantId}`,
      `create ${tenantId}`,
    ]);
    expect(store.published.slice(-2).map((event) => event.type)).toEqual([
      'member.added',
      'tenant.provisioned',
    ]);
  });

  it('undoes nothing when it cannot mark the saga compensating, so a later run resumes it', async () => {
    const { store, silos, provisioning } = setup({ failAt: 'activate' });
    store.failBeginCompensation = true;
    const error = await failure(provisioning.provision(SILO_REQUEST));
    expect(error.rolledBack).toBe(false);
    expect(error.cause).toBeInstanceOf(AggregateError);
    expect(error.message).toMatch(
      /could not be rolled back: InjectedFailure: .* The rollback failed with Error: /,
    );
    expect(store.sagaOf('quiet-pine')).toMatchObject({ state: 'running', status: 'provisioning' });
    expect(store.published.map((event) => event.type)).toEqual(['member.added']);
    expect(silos.tenants.size).toBe(1);
  });
});

describe('running provisioning again', () => {
  it('returns an active tenant as it is, without doing anything', async () => {
    const { store, silos, provisioning } = setup();
    const first = await provisioning.provision(SILO_REQUEST);
    const published = store.published.length;
    const second = await provisioning.provision(SILO_REQUEST);

    expect(second).toEqual({ ...first, outcome: 'existing', databases: [] });
    expect(store.sagas.size).toBe(1);
    expect(store.published.length).toBe(published);
    expect(silos.calls).toHaveLength(1);
  });

  it('retries a failed tenant from the start, with the same id', async () => {
    const failing = setup({ failAt: 'owner' });
    const error = await failure(failing.provisioning.provision(SILO_REQUEST));
    const healthy = provisioningUseCases({
      store: failing.store,
      silos: failing.silos,
      confirmations: failing.confirmations,
      clock: () => new Date('2026-12-01T10:00:00Z'),
      newId: () => '00000000-0000-4000-8000-00000000ffff',
    });
    const result = await healthy.provision(SILO_REQUEST);

    expect(result).toMatchObject({ tenantId: error.tenantId, outcome: 'retried' });
    expect(failing.store.sagaOf('quiet-pine')).toMatchObject({ status: 'active', attempts: 2 });
    expect(failing.silos.tenants).toEqual(new Set([error.tenantId]));
  });

  it('resumes a run that stopped half-way at the first step not done', async () => {
    const { store, silos, provisioning } = setup();
    // As if an earlier run had stopped after the silo databases (the process was killed).
    const tenantId = '0d0d0d0d-0000-4000-8000-00000000000d';
    await store.register(tenantId, SILO_REQUEST, new Date());
    await silos.create(tenantId);
    await store.completeStep(tenantId, 'databases', new Date());
    silos.calls.length = 0;

    const result = await provisioning.provision(SILO_REQUEST);
    expect(result).toMatchObject({ tenantId, outcome: 'resumed', databases: [] });
    expect(silos.calls).toEqual([]);
    expect(store.published.map((event) => event.type)).toEqual([
      'member.added',
      'tenant.provisioned',
    ]);
    expect(store.sagaOf('quiet-pine')).toMatchObject({ status: 'active' });
  });

  it.each([
    ['name', { name: 'Harbor Lamps' }],
    ['owner', { owner: 'f2f2f2f2-0000-4000-8000-0000000000f2' }],
    ['placement', { placement: 'silo' as const }],
  ])('refuses a request for the same slug with another %s', async (_field, change) => {
    const { store, provisioning } = setup();
    await provisioning.provision(POOL_REQUEST);
    const published = store.published.length;
    await expect(provisioning.provision({ ...POOL_REQUEST, ...change })).rejects.toThrow(
      ProvisioningConflictError,
    );
    expect(store.published.length).toBe(published);
    expect(store.sagaOf('harbor-lights')).toMatchObject({ status: 'active' });
  });

  it('refuses a slug taken by a tenant that existed before provisioning', async () => {
    const { store, provisioning } = setup();
    store.unmanagedSlugs.add('harbor-lights');
    await expect(provisioning.provision(POOL_REQUEST)).rejects.toThrow(
      'The slug is taken by another tenant.',
    );
    expect(store.sagas.size).toBe(0);
    expect(store.published).toEqual([]);
  });

  it('refuses to run while another run holds the slug', async () => {
    const { store, provisioning } = setup();
    const release = await store.lock('harbor-lights');
    await expect(provisioning.provision(POOL_REQUEST)).rejects.toThrow(ProvisioningInProgressError);
    expect(store.sagas.size).toBe(0);
    await release?.();
    await expect(provisioning.provision(POOL_REQUEST)).resolves.toMatchObject({
      outcome: 'created',
    });
  });
});
