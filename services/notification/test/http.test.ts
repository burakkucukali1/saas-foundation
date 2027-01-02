import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createLogger } from '@workspace/logger';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { invitationEmails } from '../src/application/invitation-emails.ts';
import { passwordResetEmails } from '../src/application/password-reset-emails.ts';
import { systemEmails } from '../src/application/system-emails.ts';
import { notificationUseCases } from '../src/application/notifications.ts';
import { unsubscribeByLink } from '../src/application/unsubscribe.ts';
import type { Notification } from '../src/domain/notification.ts';
import { createServiceApp, openApiDocument } from '../src/presentation/http/app.ts';
import { bearer, fakeAccessClient, fakeVerifier, serviceBearer } from './support/fake-access.ts';
import { inMemoryNotifications, recordingSender } from './support/in-memory-notifications.ts';
import { inMemorySystemEmails } from './support/in-memory-system-emails.ts';
import { everyoneReads, testTokens } from './support/unsubscribe.ts';

// The HTTP layer with the in-memory ports, a fake token verifier and a fake access service; the
// PostgreSQL adapters are covered in test-integration/.

let server: Server;
let base: string;
const logs: string[] = [];
let memory = inMemoryNotifications();
const sender = recordingSender();
const system = inMemorySystemEmails();
const NOW = new Date('2026-12-19T10:00:00.000Z');
/** Whom Keycloak was asked to email a reset link, and whether it fails. */
const resets: { asked: string[]; fail?: Error } = { asked: [] };
const TENANT = '0a0a0a0a-0000-4000-8000-00000000000a';
const OTHER_TENANT = '0b0b0b0b-0000-4000-8000-00000000000b';
// Fictional users: a member of both tenants, a member of TENANT only, a member without a verified
// address, a user without the permission, and one the access service cannot answer for.
const MEMBER = 'user-member';
const READER = 'user-reader';
const UNVERIFIED = 'unverified-user';
const STRANGER = 'user-stranger';
const UNANSWERED = 'user-unanswered';
const PERMISSION = 'notification.notifications.read';
const access = fakeAccessClient((check) => {
  if (check.subject === UNANSWERED) throw new Error('outage');
  if (check.permission !== PERMISSION) return false;
  if (check.subject === MEMBER || check.subject === UNVERIFIED) return true;
  return check.subject === READER && check.tenantId === TENANT;
});

beforeAll(async () => {
  const app = createServiceApp({
    logger: createLogger({
      name: 'notification-test',
      level: 'info',
      destination: { write: (line: string) => void logs.push(line) },
    }),
    // The ports read the current state of `memory`, which each test replaces.
    notifications: notificationUseCases({
      store: {
        recent: (...args) => memory.store.recent(...args),
        subscription: (...args) => memory.store.subscription(...args),
        subscribe: (...args) => memory.store.subscribe(...args),
        unsubscribe: (...args) => memory.store.unsubscribe(...args),
      },
      readersAmong: everyoneReads,
      clock: () => NOW,
    }),
    unsubscribeByLink: unsubscribeByLink({
      tokens: testTokens,
      store: { unsubscribe: (...args) => memory.store.unsubscribe(...args) },
      clock: () => NOW,
    }),
    invitationEmails: invitationEmails({
      sender,
      log: system.log,
      clock: () => NOW,
      newId: randomUUID,
      sleep: () => Promise.resolve(),
      onLogFailure: () => undefined,
    }),
    systemEmails: systemEmails({ queue: system.queue, clock: () => NOW, newId: randomUUID }),
    passwordResets: passwordResetEmails({
      sender: {
        send(subject) {
          resets.asked.push(subject);
          return resets.fail === undefined ? Promise.resolve() : Promise.reject(resets.fail);
        },
      },
      log: system.resets,
      clock: () => NOW,
      newId: randomUUID,
      onLogFailure: () => undefined,
    }),
    verifier: fakeVerifier,
    access,
    readiness: { database: () => Promise.resolve() },
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  memory = inMemoryNotifications();
});

function call(
  method: string,
  route: string,
  subject: string | undefined,
  body?: unknown,
  tenantId = TENANT,
): Promise<Response> {
  return fetch(`${base}/tenants/${tenantId}/${route}`, {
    method,
    headers: {
      ...(subject === undefined ? {} : bearer(subject)),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** Stores a notification as the event consumer would: ids ending in 1 are reached limits. */
async function notify(id: string, minute: number, tenantId = TENANT): Promise<void> {
  const occurredAt = new Date(NOW.getTime() + minute * 60_000);
  const notification: Notification = id.endsWith('1')
    ? { id, kind: 'limit-reached', params: { meter: 'members', limit: 3 }, occurredAt }
    : { id, kind: 'plan-changed', params: { plan: 'standard', previousPlan: 'free' }, occurredAt };
  await memory.inboxFor(undefined, tenantId).add(notification);
}

describe('notifications over HTTP', () => {
  it("lists the tenant's notifications newest first, with their facts", async () => {
    await notify('0f000000-0000-4000-8000-000000000001', 1);
    await notify('0f000000-0000-4000-8000-000000000002', 2);
    await notify('0f000000-0000-4000-8000-000000000012', 3, OTHER_TENANT);
    const response = await call('GET', 'notifications', MEMBER);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      items: [
        {
          id: '0f000000-0000-4000-8000-000000000002',
          kind: 'plan-changed',
          params: { plan: 'standard', previousPlan: 'free' },
          occurredAt: '2026-12-19T10:02:00.000Z',
        },
        {
          id: '0f000000-0000-4000-8000-000000000001',
          kind: 'limit-reached',
          params: { meter: 'members', limit: 3 },
          occurredAt: '2026-12-19T10:01:00.000Z',
        },
      ],
    });
  });

  it('pages by limit, and refuses a limit out of range', async () => {
    await notify('0f000000-0000-4000-8000-000000000001', 1);
    await notify('0f000000-0000-4000-8000-000000000002', 2);
    const one = (await (await call('GET', 'notifications?limit=1', MEMBER)).json()) as {
      items: unknown[];
    };
    expect(one.items).toHaveLength(1);
    for (const limit of ['0', '51', 'x']) {
      expect((await call('GET', `notifications?limit=${limit}`, MEMBER)).status).toBe(400);
    }
    expect((await call('GET', 'notifications?other=1', MEMBER)).status).toBe(400);
  });
});

describe('email subscriptions over HTTP', () => {
  it('subscribes the caller at the verified address of their token', async () => {
    expect(await (await call('GET', 'email-subscription', MEMBER)).json()).toEqual({
      subscribed: false,
    });
    const put = await call('PUT', 'email-subscription', MEMBER, {
      locale: 'de',
      tenantName: 'North',
    });
    expect(put.status).toBe(200);
    const expected = { subscribed: true, address: 'user-member@example.test', locale: 'de' };
    expect(await put.json()).toEqual(expected);
    expect(await (await call('GET', 'email-subscription', MEMBER)).json()).toEqual(expected);
    expect(await memory.store.subscription(TENANT, MEMBER)).toMatchObject({ tenantName: 'North' });
    // Each caller has their own, in each tenant.
    expect(await (await call('GET', 'email-subscription', READER)).json()).toEqual({
      subscribed: false,
    });
    expect(
      await (await call('GET', 'email-subscription', MEMBER, undefined, OTHER_TENANT)).json(),
    ).toEqual({ subscribed: false });
  });

  it('never takes the address from the body', async () => {
    const response = await call('PUT', 'email-subscription', MEMBER, {
      locale: 'en',
      tenantName: 'North',
      address: 'someone-else@example.test',
    });
    expect(response.status).toBe(400);
    expect(await memory.store.subscription(TENANT, MEMBER)).toBeUndefined();
  });

  it('answers 422 for a caller without a verified address', async () => {
    const response = await call('PUT', 'email-subscription', UNVERIFIED, {
      locale: 'en',
      tenantName: 'North',
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      detail: 'Your account has no verified email address.',
    });
  });

  it('answers 403 for a caller whose removal from the tenant is recorded', async () => {
    const inbox = memory.inboxFor(undefined, TENANT);
    await inbox.recordMembership(MEMBER, 4, false);
    const response = await call('PUT', 'email-subscription', MEMBER, {
      locale: 'en',
      tenantName: 'North',
    });
    expect(response.status).toBe(403);
    expect(await memory.store.subscription(TENANT, MEMBER)).toBeUndefined();
  });

  it.each([
    ['an unknown language', { locale: 'fr', tenantName: 'North' }],
    ['no name', { locale: 'en' }],
    ['an empty name', { locale: 'en', tenantName: '' }],
    ['a blank name', { locale: 'en', tenantName: '   ' }],
    ['a name with a line break', { locale: 'en', tenantName: 'North\nBcc: x@example.test' }],
    ['a name with a NUL', { locale: 'en', tenantName: 'North\u0000' }],
    ['a name too long', { locale: 'en', tenantName: 'n'.repeat(201) }],
  ])('answers 400 for %s', async (_case, body) => {
    expect((await call('PUT', 'email-subscription', MEMBER, body)).status).toBe(400);
  });

  it('unsubscribes with 204, also when there was nothing to end', async () => {
    await call('PUT', 'email-subscription', MEMBER, { locale: 'en', tenantName: 'North' });
    const first = await call('DELETE', 'email-subscription', MEMBER);
    expect(first.status).toBe(204);
    expect(await memory.store.subscription(TENANT, MEMBER)).toBeUndefined();
    expect((await call('DELETE', 'email-subscription', MEMBER)).status).toBe(204);
  });

  it('has no operation that writes a notification', async () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const response = await call(method, 'notifications', MEMBER, {});
      expect(response.status, method).toBe(404);
    }
  });
});

describe('invitation emails over HTTP (docs/adr/0035)', () => {
  const invitation = {
    to: 'invitee@example.test',
    locale: 'en',
    tenantName: 'North',
    acceptUrl: 'http://localhost:3000/invitations/accept?token=fictional-secret',
    expiresAt: '2027-01-04T10:00:00.000Z',
  };
  const send = (headers: Record<string, string>, body: unknown = invitation) =>
    fetch(`${base}/tenants/${TENANT}/invitation-emails`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it("sends the email at once for the tenancy service's own token, and records no secret", async () => {
    const before = sender.sent.length;
    const checks = access.checks.length;
    const response = await send(serviceBearer('tenancy'));
    expect(response.status).toBe(204);
    expect(sender.sent.slice(before)).toEqual([
      expect.objectContaining({
        to: 'invitee@example.test',
        subject: 'You are invited to North',
        text: expect.stringContaining(invitation.acceptUrl) as unknown,
      }),
    ]);
    // A service-only operation: the access service is not asked.
    expect(access.checks.length).toBe(checks);
    expect(system.rows.at(-1)).toMatchObject({
      kind: 'invitation',
      tenantId: TENANT,
      status: 'sent',
    });
    expect(JSON.stringify(system.rows)).not.toMatch(/fictional-secret|invitee@/);
  });

  it("refuses every other caller with 403: a member, a stranger, another service's token", async () => {
    const before = sender.sent.length;
    for (const headers of [bearer(MEMBER), bearer(STRANGER), serviceBearer('access')]) {
      expect((await send(headers)).status).toBe(403);
    }
    expect((await send({})).status).toBe(401);
    expect(sender.sent.length).toBe(before);
  });

  it('answers 503 when the mail server does not take the email', async () => {
    sender.fail = new Error('fictional outage: refused invitee@example.test');
    try {
      expect((await send(serviceBearer('tenancy'))).status).toBe(503);
      // The log says so, without the address, the link or the provider's words.
      const said = logs.join('');
      expect(said).toContain('invitation email not sent');
      expect(said).not.toMatch(/invitee@|fictional-secret|fictional outage/);
    } finally {
      sender.fail = undefined;
    }
  });

  it.each([
    ['an address that is none', { ...invitation, to: 'not-an-address' }],
    ['a link that is not http', { ...invitation, acceptUrl: 'javascript:alert(1)' }],
    ['a link with a line break', { ...invitation, acceptUrl: 'http://localhost/a\nBcc: x' }],
    ['a name with a line break', { ...invitation, tenantName: 'North\nBcc: x@example.test' }],
    ['a blank name', { ...invitation, tenantName: '   ' }],
    ['an unknown language', { ...invitation, locale: 'fr' }],
    ['a field too many', { ...invitation, cc: 'other@example.test' }],
  ])('answers 400 for %s', async (_case, body) => {
    expect((await send(serviceBearer('tenancy'), body)).status).toBe(400);
  });
});

describe('password reset emails over HTTP (docs/adr/0050)', () => {
  const ask = (headers: Record<string, string>, body: unknown = { locale: 'en' }) =>
    fetch(`${base}/me/password-reset-emails`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  beforeEach(() => {
    resets.asked = [];
    delete resets.fail;
    system.rows.length = 0;
  });

  it("has Keycloak email the token's user, without asking for a tenant's permission", async () => {
    const checks = access.checks.length;
    expect((await ask(bearer(STRANGER))).status).toBe(204);
    expect(resets.asked).toEqual([STRANGER]);
    expect(access.checks.length).toBe(checks);
  });

  it('answers 429 to a second request at once, and names the daily limit', async () => {
    expect((await ask(bearer(MEMBER))).status).toBe(204);
    const soon = await ask(bearer(MEMBER));
    expect(soon.status).toBe(429);
    expect(await soon.json()).not.toHaveProperty('code');
    const [row] = system.rows;
    if (row === undefined) throw new Error('one row');
    for (let index = 0; index < 4; index += 1) {
      system.rows.push({ ...row, id: `earlier-${String(index)}` });
    }
    const daily = await ask(bearer(MEMBER));
    expect(daily.status).toBe(429);
    expect(await daily.json()).toMatchObject({ code: 'daily-limit' });
    expect(resets.asked).toEqual([MEMBER]);
  });

  it('refuses a caller without a verified address, a service, a stranger to the realm, and a chosen user', async () => {
    expect((await ask(bearer(UNVERIFIED))).status).toBe(422);
    expect((await ask(serviceBearer('tenancy'))).status).toBe(403);
    expect((await ask({})).status).toBe(401);
    expect((await ask(bearer(MEMBER), { locale: 'en', subject: READER })).status).toBe(400);
    expect((await ask(bearer(MEMBER), { locale: 'fr' })).status).toBe(400);
    expect(resets.asked).toEqual([]);
  });

  it('answers 503 when Keycloak does not send it, and logs neither the user nor its words', async () => {
    const before = logs.length;
    resets.fail = new Error(`fictional refusal for ${MEMBER}`);
    expect((await ask(bearer(MEMBER))).status).toBe(503);
    const said = logs.slice(before).join('');
    expect(said).toContain('password reset email not sent');
    expect(said).not.toMatch(/fictional refusal/);
    expect(said).not.toContain(MEMBER);
  });
});

describe('welcome emails over HTTP (docs/adr/0039)', () => {
  const welcome = { to: 'owner@example.test', locale: 'de', tenantName: 'North' };
  const send = (headers: Record<string, string>, body: unknown = welcome) =>
    fetch(`${base}/tenants/${TENANT}/welcome-emails`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it("queues the email for the tenancy service's own token", async () => {
    const before = system.rows.length;
    const checks = access.checks.length;
    expect((await send(serviceBearer('tenancy'))).status).toBe(204);
    expect(system.rows.slice(before)).toMatchObject([
      {
        kind: 'welcome',
        tenantId: TENANT,
        locale: 'de',
        status: 'queued',
        queued: {
          to: 'owner@example.test',
          email: { kind: 'welcome', params: { tenantName: 'North' } },
        },
      },
    ]);
    expect(access.checks.length).toBe(checks);
  });

  it('refuses every other caller: 403 with a token, 401 without', async () => {
    const before = system.rows.length;
    for (const headers of [bearer(MEMBER), bearer(STRANGER), serviceBearer('access')]) {
      expect((await send(headers)).status).toBe(403);
    }
    expect((await send({})).status).toBe(401);
    expect(system.rows.length).toBe(before);
  });

  it('answers 204 while the mail server is down: the email waits in the queue', async () => {
    sender.fail = new Error('fictional outage');
    try {
      expect((await send(serviceBearer('tenancy'))).status).toBe(204);
    } finally {
      sender.fail = undefined;
    }
  });

  it.each([
    ['an address that is none', { ...welcome, to: 'not-an-address' }],
    ['a name with a line break', { ...welcome, tenantName: 'North\nBcc: x@example.test' }],
    ['a blank name', { ...welcome, tenantName: '   ' }],
    ['a name too long', { ...welcome, tenantName: 'x'.repeat(201) }],
    ['an unknown language', { ...welcome, locale: 'fr' }],
    ['a field too many', { ...welcome, acceptUrl: 'http://localhost/' }],
  ])('answers 400 for %s', async (_case, body) => {
    expect((await send(serviceBearer('tenancy'), body)).status).toBe(400);
  });
});

describe('access', () => {
  it.each([
    ['GET', 'notifications'],
    ['GET', 'email-subscription'],
    ['PUT', 'email-subscription'],
    ['DELETE', 'email-subscription'],
  ])(
    '%s %s answers 401 without a token, before asking the access service',
    async (method, route) => {
      const before = access.checks.length;
      const response = await call(
        method,
        route,
        undefined,
        method === 'PUT' ? { locale: 'en', tenantName: 'North' } : undefined,
      );
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toMatch(/^Bearer/);
      expect(access.checks.length).toBe(before);
    },
  );

  it(`asks for ${PERMISSION} in the tenant of the path, forwarding the token`, async () => {
    expect((await call('GET', 'notifications', READER)).status).toBe(200);
    expect(access.checks.at(-1)).toEqual({
      token: 'token-of-user-reader',
      subject: READER,
      tenantId: TENANT,
      permission: PERMISSION,
    });
  });

  it('denies by default: 403 without the permission, or in another tenant', async () => {
    expect((await call('GET', 'notifications', STRANGER)).status).toBe(403);
    expect((await call('GET', 'notifications', READER, undefined, OTHER_TENANT)).status).toBe(403);
    const put = await call(
      'PUT',
      'email-subscription',
      READER,
      { locale: 'en', tenantName: 'South' },
      OTHER_TENANT,
    );
    expect(put.status).toBe(403);
    expect(await memory.store.subscription(OTHER_TENANT, READER)).toBeUndefined();
  });

  it('fails closed with 503 when the access service gives no decision', async () => {
    expect((await call('GET', 'notifications', UNANSWERED)).status).toBe(503);
  });

  it('answers 400 for a tenant id that is not a UUID', async () => {
    expect((await call('GET', 'notifications', MEMBER, undefined, 'not-a-uuid')).status).toBe(400);
  });

  it('reports readiness without a token', async () => {
    expect((await fetch(`${base}/health/ready`)).status).toBe(200);
  });
});

describe('the link of an email (docs/adr/0069)', () => {
  const unsubscribe = (token: unknown): Promise<Response> =>
    fetch(`${base}/unsubscribes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
  const claim = { tenantId: TENANT, subject: MEMBER };
  const later = new Date(NOW.getTime() + 60_000);

  it('ends that one subscription without an access token, and again changes nothing', async () => {
    for (const subject of [MEMBER, READER]) {
      await memory.store.subscribe(TENANT, {
        subject,
        address: `${subject}@example.test`,
        locale: 'en',
        tenantName: 'North',
        subscribedAt: NOW,
      });
    }
    const token = testTokens.issue(claim, later);
    expect((await unsubscribe(token)).status).toBe(204);
    expect(await memory.store.subscription(TENANT, MEMBER)).toBeUndefined();
    expect(await memory.store.subscription(TENANT, READER)).toBeDefined();
    expect((await unsubscribe(token)).status).toBe(204);
    // The token opens one subscription and is a secret of its reader: no log keeps it.
    expect(logs.join('')).not.toContain(token);
  });

  it('answers 422 for an expired or forged token, and 400 for what is none', async () => {
    expect((await unsubscribe(testTokens.issue(claim, NOW))).status).toBe(422);
    expect((await unsubscribe('forged.token')).status).toBe(422);
    expect((await unsubscribe('not a token')).status).toBe(400);
    expect((await unsubscribe('x'.repeat(1001))).status).toBe(400);
    expect((await unsubscribe(undefined)).status).toBe(400);
  });
});

describe('openapi.json', () => {
  it('is up to date with the operations (run `pnpm openapi` after changing them)', () => {
    const committed: unknown = JSON.parse(
      readFileSync(path.join(import.meta.dirname, '..', 'openapi.json'), 'utf8'),
    );
    expect(committed).toEqual(openApiDocument());
  });
});
