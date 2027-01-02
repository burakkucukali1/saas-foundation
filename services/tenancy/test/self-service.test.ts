import type { AddressInfo } from 'node:net';
import { TENANT_ORIGINS as CONTRACT_ORIGINS } from '@workspace/contracts';
import { createLogger } from '@workspace/logger';
import { afterEach, describe, expect, it } from 'vitest';
import { invitationUseCases } from '../src/application/invitations.ts';
import { memberUseCases, type MemberChecks } from '../src/application/members.ts';
import { operatorUseCases } from '../src/application/operator.ts';
import {
  OwnerNotConfirmedError,
  ProvisioningConflictError,
  ProvisioningFailedError,
  ProvisioningInProgressError,
  provisioningUseCases,
} from '../src/application/provisioning.ts';
import {
  EmailNotVerifiedError,
  HasTenantError,
  SelfServiceUnavailableError,
  selfServiceUseCases,
  type SelfServiceRequest,
  type SelfServiceUseCases,
} from '../src/application/self-service.ts';
import { tenantUseCases } from '../src/application/tenants.ts';
import { ProvisioningRuleError, TENANT_ORIGINS } from '../src/domain/provisioning.ts';
import { createServiceApp } from '../src/presentation/http/app.ts';
import {
  countingSecrets,
  fakeAccessClient,
  fakeDirectory,
  inMemoryInvitationStore,
  inMemoryMemberStore,
  recordingMailer,
} from './support/fake-members.ts';
import {
  fakeListeners,
  inMemorySelfServiceOwners,
  recordingWelcomeMailer,
} from './support/fake-self-service.ts';
import { bearer, fakeVerifier, serviceBearer } from './support/fake-verifier.ts';
import { inMemoryOperatorDirectory } from './support/in-memory-operator-directory.ts';
import {
  inMemoryProvisioningStore,
  inMemorySiloDatabases,
} from './support/in-memory-provisioning.ts';
import { inMemoryTenantDirectory } from './support/in-memory-tenant-directory.ts';

// Self-service tenants (docs/adr/0039): the use case over the in-memory saga, then the HTTP
// operation. Fictional users and tenants; a user's verified address is `<subject>@example.test`.

const NOW = new Date('2026-12-28T10:00:00.000Z');
const CAROL = 'c0c0c0c0-0000-4000-8000-00000000000c';
const CAROL_EMAIL = `${CAROL}@example.test`;
const DAVE = 'd0d0d0d0-0000-4000-8000-00000000000d';
const DAVE_EMAIL = `${DAVE}@example.test`;
const ERIN = 'e0e0e0e0-0000-4000-8000-00000000000e';
const ERIN_EMAIL = `${ERIN}@example.test`;
const REQUEST: SelfServiceRequest = {
  slug: 'lantern-studio',
  name: '  Lantern Studio ',
  locale: 'de',
};

function setup(maxConcurrent?: number) {
  const store = inMemoryProvisioningStore();
  const owners = inMemorySelfServiceOwners(store);
  const listeners = fakeListeners();
  const welcome = recordingWelcomeMailer();
  let ids = 0;
  const selfService = selfServiceUseCases({
    owners,
    listen: () => listeners.listen(),
    provisioning: (confirmations) =>
      provisioningUseCases({
        store,
        silos: inMemorySiloDatabases(),
        confirmations,
        clock: () => NOW,
        newId: () => {
          ids += 1;
          return `00000000-0000-4000-8000-${String(ids).padStart(12, '0')}`;
        },
      }),
    welcome,
    ...(maxConcurrent === undefined ? {} : { maxConcurrent }),
  });
  return { store, owners, listeners, welcome, selfService };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
}

describe('a tenant made for oneself', () => {
  it('is a pool tenant through the saga, owned by the user, then welcomed in their language', async () => {
    const { store, owners, listeners, welcome, selfService } = setup();

    const tenant = await selfService.create({ subject: CAROL, email: CAROL_EMAIL }, REQUEST);

    expect(tenant).toEqual({
      id: tenant.id,
      slug: 'lantern-studio',
      name: 'Lantern Studio',
      welcomed: true,
    });
    expect(store.sagaOf('lantern-studio')).toMatchObject({
      status: 'active',
      request: { owner: CAROL, placement: 'pool', origin: 'self-service' },
    });
    expect(store.members).toEqual(new Set([`${tenant.id}/${CAROL}`]));
    expect(store.published.at(-1)).toEqual({
      type: 'tenant.provisioned',
      tenantId: tenant.id,
      placement: 'pool',
      origin: 'self-service',
    });
    expect(welcome.sent).toEqual([
      {
        tenantId: tenant.id,
        email: { to: CAROL_EMAIL, locale: 'de', tenantName: 'Lantern Studio' },
      },
    ]);
    // The listener of this request was closed, and the user's lock released.
    expect(listeners.counts).toEqual({ opened: 1, closed: 1 });
    expect(owners.locked.size).toBe(0);
  });

  it('needs a verified address, and does nothing without one', async () => {
    const { store, listeners, welcome, selfService } = setup();
    const error = await rejection(selfService.create({ subject: CAROL }, REQUEST));
    expect(error).toBeInstanceOf(EmailNotVerifiedError);
    expect(store.sagas.size).toBe(0);
    expect(listeners.counts.opened).toBe(0);
    expect(welcome.sent).toEqual([]);
  });

  it('is refused to a user who is a member of a tenant already', async () => {
    const { store, owners, selfService } = setup();
    owners.otherMembers.add(CAROL);
    const error = await rejection(
      selfService.create({ subject: CAROL, email: CAROL_EMAIL }, REQUEST),
    );
    expect(error).toBeInstanceOf(HasTenantError);
    expect(store.sagas.size).toBe(0);
    expect(owners.locked.size).toBe(0);
  });

  it('makes one tenant only, however many requests of the user come at once', async () => {
    const { store, selfService } = setup();
    const user = { subject: CAROL, email: CAROL_EMAIL };
    const results = await Promise.allSettled([
      selfService.create(user, REQUEST),
      selfService.create(user, { ...REQUEST, slug: 'lantern-studio-two' }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    const refused = results.find((result) => result.status === 'rejected');
    expect(refused?.reason).toBeInstanceOf(ProvisioningInProgressError);
    expect(store.sagas.size).toBe(1);
  });

  it('is refused a second tenant once the first is made', async () => {
    const { store, selfService } = setup();
    const user = { subject: CAROL, email: CAROL_EMAIL };
    await selfService.create(user, REQUEST);
    const error = await rejection(selfService.create(user, { ...REQUEST, slug: 'second-lantern' }));
    expect(error).toBeInstanceOf(HasTenantError);
    expect(store.sagas.size).toBe(1);
  });

  it('is refused when the slug belongs to another tenant', async () => {
    const { store, welcome, selfService } = setup();
    store.unmanagedSlugs.add('lantern-studio');
    const error = await rejection(
      selfService.create({ subject: CAROL, email: CAROL_EMAIL }, REQUEST),
    );
    expect(error).toBeInstanceOf(ProvisioningConflictError);
    expect(store.members.size).toBe(0);
    expect(welcome.sent).toEqual([]);
  });

  it.each(['failed', 'running'] as const)(
    'never hands another user’s %s tenant over to the caller',
    async (state) => {
      const { store, listeners, welcome, selfService } = setup();
      const tenantId = '0d0d0d0d-0000-4000-8000-00000000000d';
      await store.register(
        tenantId,
        {
          slug: 'lantern-studio',
          name: 'Lantern',
          owner: DAVE,
          placement: 'pool',
          origin: 'self-service',
        },
        NOW,
      );
      if (state === 'failed') await store.fail(tenantId, 'the owner was not confirmed', NOW);
      const error = await rejection(
        selfService.create({ subject: CAROL, email: CAROL_EMAIL }, REQUEST),
      );
      expect(error).toBeInstanceOf(ProvisioningConflictError);
      expect(store.sagaOf('lantern-studio')).toMatchObject({
        state,
        attempts: 1,
        request: { owner: DAVE },
      });
      expect(store.members.size).toBe(0);
      expect(welcome.sent).toEqual([]);
      expect(listeners.counts.opened).toBe(1);
    },
  );

  it('answers 503 at once to one request more than may run at a time', async () => {
    const { store, listeners, selfService } = setup(2);
    const open = listeners.hold();
    const waiting = [
      selfService.create({ subject: CAROL, email: CAROL_EMAIL }, REQUEST),
      selfService.create({ subject: DAVE, email: DAVE_EMAIL }, { ...REQUEST, slug: 'dave-studio' }),
    ];
    const third = await rejection(
      selfService.create({ subject: ERIN, email: ERIN_EMAIL }, { ...REQUEST, slug: 'erin-studio' }),
    );
    expect(third).toBeInstanceOf(SelfServiceUnavailableError);
    open();
    await Promise.all(waiting);
    expect(store.sagas.size).toBe(2);
    // Once they finished, there is room again.
    await selfService.create(
      { subject: ERIN, email: ERIN_EMAIL },
      { ...REQUEST, slug: 'erin-studio' },
    );
    expect(store.sagas.size).toBe(3);
  });

  it('never hands over an active tenant of the slug whose owner left it', async () => {
    const { store, welcome, selfService } = setup();
    const user = { subject: CAROL, email: CAROL_EMAIL };
    await selfService.create(user, REQUEST);
    store.members.clear();
    const error = await rejection(selfService.create(user, REQUEST));
    expect(error).toBeInstanceOf(ProvisioningConflictError);
    expect(welcome.sent).toHaveLength(1);
  });

  it('is undone, and sends no welcome, when the access service never confirms the owner', async () => {
    const { store, owners, listeners, welcome, selfService } = setup();
    listeners.answering = false;
    const error = await rejection(
      selfService.create({ subject: CAROL, email: CAROL_EMAIL }, REQUEST),
    );
    expect(error).toBeInstanceOf(ProvisioningFailedError);
    expect(error instanceof ProvisioningFailedError ? error.cause : undefined).toBeInstanceOf(
      OwnerNotConfirmedError,
    );
    expect(store.sagaOf('lantern-studio')).toMatchObject({ status: 'failed', state: 'failed' });
    expect(store.members.size).toBe(0);
    expect(welcome.sent).toEqual([]);
    expect(listeners.counts).toEqual({ opened: 1, closed: 1 });
    expect(owners.locked.size).toBe(0);
  });

  it('can be asked again after it was undone, and finishes the same tenant', async () => {
    const { store, listeners, selfService } = setup();
    const user = { subject: CAROL, email: CAROL_EMAIL };
    listeners.answering = false;
    await rejection(selfService.create(user, REQUEST));
    listeners.answering = true;
    const tenant = await selfService.create(user, REQUEST);
    expect(store.sagaOf('lantern-studio')).toMatchObject({ status: 'active', attempts: 2 });
    expect(tenant.slug).toBe('lantern-studio');
  });

  it('finishes an unfinished tenant of the user with its own slug, and no other', async () => {
    const { store, selfService } = setup();
    const user = { subject: CAROL, email: CAROL_EMAIL };
    // A saga that stopped half-way, after its first step (the process died).
    await store.register(
      '0d0d0d0d-0000-4000-8000-00000000000d',
      {
        slug: 'lantern-studio',
        name: 'Lantern Studio',
        owner: CAROL,
        placement: 'pool',
        origin: 'self-service',
      },
      NOW,
    );

    const other = await rejection(selfService.create(user, { ...REQUEST, slug: 'other-lantern' }));
    expect(other).toBeInstanceOf(ProvisioningInProgressError);

    const tenant = await selfService.create(user, REQUEST);
    expect(tenant.id).toBe('0d0d0d0d-0000-4000-8000-00000000000d');
    expect(store.sagaOf('lantern-studio')).toMatchObject({ status: 'active' });
  });

  it('answers 503 without a broker, before anything is written', async () => {
    const { store, listeners, selfService } = setup();
    listeners.down = true;
    const error = await rejection(
      selfService.create({ subject: CAROL, email: CAROL_EMAIL }, REQUEST),
    );
    expect(error).toBeInstanceOf(SelfServiceUnavailableError);
    expect(store.sagas.size).toBe(0);
  });

  it('keeps the tenant when the welcome email cannot be sent', async () => {
    const { store, welcome, selfService } = setup();
    welcome.failing = true;
    const tenant = await selfService.create({ subject: CAROL, email: CAROL_EMAIL }, REQUEST);
    expect(tenant.welcomed).toBe(false);
    expect(store.sagaOf('lantern-studio')).toMatchObject({ status: 'active' });
  });

  it('names the origins as the event contract does', () => {
    expect([...TENANT_ORIGINS]).toEqual([...CONTRACT_ORIGINS]);
  });
});

const notAsked: MemberChecks = {
  memberLimit: () => Promise.reject(new Error('not asked here')),
  mayGiveRole: () => Promise.reject(new Error('not asked here')),
  beginRemoval: () => Promise.reject(new Error('not asked here')),
};

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

/** The service with `selfService`; the other operations are not asked here. */
async function serve(
  selfService: SelfServiceUseCases,
  logger = createLogger({ name: 'tenancy-test', level: 'silent' }),
): Promise<string> {
  const members = inMemoryMemberStore([]);
  const app = createServiceApp({
    logger,
    tenants: tenantUseCases({ tenants: inMemoryTenantDirectory([], []) }),
    members: memberUseCases({
      store: members,
      checks: notAsked,
      directory: fakeDirectory(),
      clock: () => NOW,
    }),
    invitations: invitationUseCases({
      store: inMemoryInvitationStore(members, []),
      checks: notAsked,
      secrets: countingSecrets(),
      mailer: recordingMailer(),
      acceptUrl: () => 'http://localhost/not-asked-here',
      clock: () => NOW,
    }),
    operator: operatorUseCases({ directory: inMemoryOperatorDirectory([], []), clock: () => NOW }),
    selfService,
    // No permission is asked: a user without a tenant holds none.
    access: fakeAccessClient(() => false),
    verifier: fakeVerifier,
    readiness: {},
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  closers.push(
    () =>
      new Promise((resolve) =>
        server.close(() => {
          resolve();
        }),
      ),
  );
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
}

function post(base: string, subject: string | undefined, body: unknown): Promise<Response> {
  return fetch(`${base}/tenants`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(subject ? bearer(subject) : {}) },
    body: JSON.stringify(body),
  });
}

describe('POST /tenants', () => {
  it('answers 201 with the tenant made for the caller', async () => {
    const { store, selfService } = setup();
    const base = await serve(selfService);
    const response = await post(base, CAROL, REQUEST);
    expect(response.status).toBe(201);
    const tenant: unknown = await response.json();
    const saga = store.sagaOf('lantern-studio');
    expect(tenant).toEqual({ id: saga?.tenantId, slug: 'lantern-studio', name: 'Lantern Studio' });
    expect(saga?.request.owner).toBe(CAROL);
  });

  it('answers 401 without a token, and 403 for an address that is not verified', async () => {
    const { store, selfService } = setup();
    const base = await serve(selfService);
    expect((await post(base, undefined, REQUEST)).status).toBe(401);
    expect((await post(base, 'unverified-carol', REQUEST)).status).toBe(403);
    // A service's own token has no address, so it makes no tenant either.
    const asService = await fetch(`${base}/tenants`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...serviceBearer('operator') },
      body: JSON.stringify(REQUEST),
    });
    expect(asService.status).toBe(403);
    expect(store.sagas.size).toBe(0);
  });

  it('answers 409 to a member of a tenant', async () => {
    const { owners, selfService } = setup();
    owners.otherMembers.add(CAROL);
    const base = await serve(selfService);
    expect((await post(base, CAROL, REQUEST)).status).toBe(409);
  });

  it.each([
    ['a slug that is no slug', { ...REQUEST, slug: 'Lantern Studio' }],
    ['a blank name', { ...REQUEST, name: '   ' }],
    ['a name with a line break', { ...REQUEST, name: 'Lantern\nStudio' }],
    ['a name too long', { ...REQUEST, name: 'x'.repeat(201) }],
    ['a language the emails lack', { ...REQUEST, locale: 'fr' }],
    ['an owner of its own choosing', { ...REQUEST, owner: 'someone-else' }],
    ['a placement of its own choosing', { ...REQUEST, placement: 'silo' }],
  ])('refuses %s with 400, before anything is made', async (_case, body) => {
    const { store, selfService } = setup();
    const base = await serve(selfService);
    expect((await post(base, CAROL, body)).status).toBe(400);
    expect(store.sagas.size).toBe(0);
  });

  it.each<[Error, number, string?]>([
    [new ProvisioningRuleError('The slug is not allowed.'), 422],
    [new ProvisioningInProgressError(), 409],
    [new ProvisioningConflictError('The slug is taken by another tenant.'), 409, 'slug-taken'],
    [new HasTenantError(), 409, 'has-tenant'],
    [new EmailNotVerifiedError(), 403],
    [new SelfServiceUnavailableError(new Error('ECONNREFUSED')), 503],
    [new ProvisioningFailedError('0d0d0d0d-0000-4000-8000-00000000000d', new Error('x')), 503],
    [new Error('unexpected'), 500],
  ])('maps %s to %i', async (error, status, code) => {
    const base = await serve({ create: () => Promise.reject(error) });
    const response = await post(base, CAROL, REQUEST);
    expect(response.status).toBe(status);
    expect(((await response.json()) as { code?: string }).code).toBe(code);
  });

  it('answers 409 when the slug of an unfinished tenant is asked for with another name', async () => {
    const { listeners, selfService } = setup();
    const base = await serve(selfService);
    listeners.answering = false;
    expect((await post(base, CAROL, REQUEST)).status).toBe(503);
    listeners.answering = true;
    const other = await post(base, CAROL, { ...REQUEST, name: 'Another Studio' });
    expect(other.status).toBe(409);
    expect(await other.json()).toMatchObject({ code: 'slug-taken' });
    // With its own name it is finished.
    expect((await post(base, CAROL, REQUEST)).status).toBe(201);
  });

  const fault = new TypeError('connect to broker.example.test failed');
  it.each<[string, Error, Record<string, unknown>]>([
    [
      'an unavailable broker',
      new SelfServiceUnavailableError(fault),
      { error: 'SelfServiceUnavailableError', causes: ['TypeError'] },
    ],
    [
      'a saga that was undone',
      new ProvisioningFailedError('0d0d0d0d-0000-4000-8000-00000000000d', fault),
      { error: 'ProvisioningFailedError', causes: ['TypeError'], rolledBack: true },
    ],
    [
      'a saga whose undo failed too',
      new ProvisioningFailedError(
        '0d0d0d0d-0000-4000-8000-00000000000d',
        fault,
        new RangeError('broker.example.test again'),
      ),
      { error: 'ProvisioningFailedError', causes: ['TypeError', 'RangeError'], rolledBack: false },
    ],
  ])('logs the kinds of failure behind a 503 for %s, and no host', async (_case, error, logged) => {
    const lines: string[] = [];
    const logger = createLogger({
      name: 'tenancy-test',
      destination: { write: (line: string) => lines.push(line) },
    });
    const base = await serve({ create: () => Promise.reject(error) }, logger);
    const response = await post(base, CAROL, REQUEST);
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('broker.example.test');
    const line = lines.find((each) => each.includes('self-service tenant not made'));
    expect(JSON.parse(line ?? '{}')).toMatchObject(logged);
    expect(lines.join('')).not.toContain('broker.example.test');
  });
});
