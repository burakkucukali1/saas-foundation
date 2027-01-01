import { ApiError } from '@workspace/web-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The backend-for-frontend's calls to the entitlement, audit and notification services, with the runtime and the
// token stubbed and the HTTP answer given here (fetch); the services are tested in services/.

vi.mock('server-only', () => ({}));
vi.mock('../src/server/access-token.ts', () => ({
  NotSignedInError: class NotSignedInError extends Error {},
  currentAccessToken: () => Promise.resolve('fictional-token'),
}));
vi.mock('../src/server/runtime.ts', () => ({
  webRuntime: () =>
    Promise.resolve({
      config: {
        tenancyUrl: new URL('http://tenancy.example.test'),
        accessUrl: new URL('http://access.example.test'),
        entitlementUrl: new URL('http://entitlement.example.test'),
        auditUrl: new URL('http://audit.example.test'),
        notificationUrl: new URL('http://notification.example.test'),
        billingUrl: new URL('http://billing.example.test'),
      },
    }),
}));

const {
  billingOf,
  hostedPageFor,
  setCancelAtPeriodEnd,
  entitlementsOf,
  emailSubscriptionOf,
  notificationsOf,
  recentActivityOf,
  memberNamesOf,
  emailTenantName,
  subscribeByEmail,
  unsubscribeByEmail,
} = await import('../src/server/tenant-data.ts');

const tenant = { id: '0a0a0a0a-0000-4000-8000-00000000000a', slug: 'north', name: 'North' };
const requests: { url: string; authorization: string | null }[] = [];

function answer(status: number, body: unknown): void {
  vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) => {
    requests.push({
      url: String(input),
      authorization: new Headers(init?.headers).get('authorization'),
    });
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': status < 300 ? 'application/json' : 'application/problem+json' },
      }),
    );
  });
}

beforeEach(() => {
  requests.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('entitlementsOf', () => {
  it("reads the tenant's entitlements with the user's token", async () => {
    const entitlements = {
      plan: { key: 'free', name: 'Free' },
      features: [],
      meters: [{ meter: 'members', kind: 'gauge', limit: 3, used: 1 }],
    };
    answer(200, entitlements);
    // A tolerant reader: only the fields the page uses.
    expect(await entitlementsOf(tenant)).toEqual({
      ...entitlements,
      meters: [{ meter: 'members', limit: 3, used: 1 }],
    });
    expect(requests).toEqual([
      {
        url: 'http://entitlement.example.test/tenants/0a0a0a0a-0000-4000-8000-00000000000a/entitlements',
        authorization: 'Bearer fictional-token',
      },
    ]);
  });

  it('hides the plan from a user without the permission (403), which is no failure', async () => {
    answer(403, { status: 403, title: 'Forbidden' });
    expect(await entitlementsOf(tenant)).toBe('hidden');
  });

  it('fails on any other error, so the panel says the plan could not be loaded', async () => {
    answer(500, { status: 500, title: 'Internal Server Error' });
    await expect(entitlementsOf(tenant)).rejects.toBeInstanceOf(ApiError);
  });
});

describe('recentActivityOf', () => {
  const item = {
    id: '00000000-0000-4000-8000-000000000001',
    type: 'access.role.changed.v1',
    source: 'access',
    correlationId: 'req-1',
    occurredAt: '2026-12-15T10:00:00.000Z',
    recordedAt: '2026-12-15T10:00:00.100Z',
    payload: { roleId: '0c0c0c0c-0000-4000-8000-00000000000c' },
  };

  it("reads the tenant's latest audit records with the user's token", async () => {
    answer(200, { items: [item], nextCursor: 'eyJ9' });
    // A tolerant reader: only the fields the page uses.
    expect(await recentActivityOf(tenant)).toEqual({
      items: [
        {
          id: item.id,
          type: item.type,
          occurredAt: item.occurredAt,
          payload: item.payload,
        },
      ],
    });
    expect(requests).toEqual([
      {
        url: 'http://audit.example.test/tenants/0a0a0a0a-0000-4000-8000-00000000000a/audit-records?limit=50',
        authorization: 'Bearer fictional-token',
      },
    ]);
  });

  it('fails on an answer that is not a page of records, rather than show broken rows', async () => {
    answer(200, { items: [{ type: 'access.role.changed.v1', occurredAt: 'yesterday' }] });
    await expect(recentActivityOf(tenant)).rejects.toMatchObject({
      name: 'ApiError',
      status: 502,
    });
    expect(requests).toHaveLength(1);
  });

  it('hides the activity from a user without the permission (403), which is no failure', async () => {
    answer(403, { status: 403, title: 'Forbidden' });
    expect(await recentActivityOf(tenant)).toBe('hidden');
  });

  it('fails on any other error, so the panel says the activity could not be loaded', async () => {
    answer(503, { status: 503, title: 'Service Unavailable' });
    await expect(recentActivityOf(tenant)).rejects.toBeInstanceOf(ApiError);
  });
});

describe('memberNamesOf', () => {
  it('calls a member by the name, else the address, and knows who has neither', async () => {
    const since = '2026-12-01T10:00:00.000Z';
    answer(200, {
      items: [
        { subject: 'user-a', since, name: 'Alice Example', email: 'alice@example.test' },
        { subject: 'user-b', since, email: 'bob@example.test' },
        { subject: 'user-c', since },
      ],
    });
    expect([...(await memberNamesOf(tenant))]).toEqual([
      ['user-a', 'Alice Example'],
      ['user-b', 'bob@example.test'],
      ['user-c', undefined],
    ]);
  });
});

interface SentRequest {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

/** Answers each request by its URL; keeps method, URL and JSON body. */
function answerBy(route: (url: string) => { status: number; body?: unknown }): SentRequest[] {
  const sent: SentRequest[] = [];
  vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    sent.push({
      method: init?.method ?? 'GET',
      url,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    });
    const { status, body } = route(url);
    return Promise.resolve(
      new Response(body === undefined ? null : JSON.stringify(body), {
        status,
        headers: { 'content-type': status < 300 ? 'application/json' : 'application/problem+json' },
      }),
    );
  });
  return sent;
}

const NOTIFICATIONS = {
  items: [
    {
      id: '0f000000-0000-4000-8000-000000000001',
      kind: 'plan-changed',
      params: { plan: 'standard', previousPlan: 'free' },
      occurredAt: '2026-12-19T10:00:00.000Z',
    },
  ],
};

const OWN = 'http://notification.example.test/tenants/0a0a0a0a-0000-4000-8000-00000000000a';

describe('notificationsOf and emailSubscriptionOf', () => {
  it("read the tenant's ten latest notifications, and the user's subscription", async () => {
    const subscription = { subscribed: true, address: 'alice@example.test', locale: 'en' };
    const sent = answerBy((url) => ({
      status: 200,
      body: url.includes('/notifications') ? NOTIFICATIONS : subscription,
    }));
    expect(await notificationsOf(tenant)).toEqual(NOTIFICATIONS);
    expect(await emailSubscriptionOf(tenant)).toEqual(subscription);
    expect(sent.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `GET ${OWN}/notifications?limit=10`,
      `GET ${OWN}/email-subscription`,
    ]);
  });

  it.each([
    ['notificationsOf', notificationsOf],
    ['emailSubscriptionOf', emailSubscriptionOf],
  ])('%s: a 403 hides it, which is no failure; anything else unexpected fails', async (_, read) => {
    answerBy(() => ({ status: 403, body: { title: 'Forbidden', status: 403 } }));
    expect(await read(tenant)).toBe('hidden');
    answerBy(() => ({ status: 200, body: { items: [{ id: 'not-a-uuid' }] } }));
    await expect(read(tenant)).rejects.toMatchObject({ status: 502 });
    answerBy(() => ({ status: 500, body: { title: 'Internal', status: 500 } }));
    await expect(read(tenant)).rejects.toBeInstanceOf(ApiError);
  });
});

const TENANT_PATH = 'http://billing.example.test/tenants/0a0a0a0a-0000-4000-8000-00000000000a';

describe('billingOf', () => {
  it("reads the tenant's subscription and the plans it can buy", async () => {
    const billing = {
      provider: 'fake',
      plans: [{ key: 'team', name: 'Team' }],
      subscription: null,
    };
    const sent = answerBy(() => ({ status: 200, body: billing }));
    expect(await billingOf(tenant)).toEqual(billing);
    expect(sent.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `GET ${TENANT_PATH}/billing`,
    ]);
  });

  it('hides the panel from a user without the permission (403), and fails on others', async () => {
    answerBy(() => ({ status: 403, body: { title: 'Forbidden', status: 403 } }));
    expect(await billingOf(tenant)).toBe('hidden');
    answerBy(() => ({ status: 500, body: { title: 'Internal', status: 500 } }));
    await expect(billingOf(tenant)).rejects.toBeInstanceOf(ApiError);
  });
});

describe('hostedPageFor', () => {
  it("asks for checkout with the tenant's own page to come back to", async () => {
    const sent = answerBy(() => ({ status: 201, body: { url: 'https://pay.example.test/c/1' } }));
    expect(await hostedPageFor(tenant, { page: 'checkout', plan: 'team' })).toEqual({
      url: 'https://pay.example.test/c/1',
    });
    expect(sent).toEqual([
      {
        method: 'POST',
        url: `${TENANT_PATH}/checkout-sessions`,
        body: { plan: 'team', returnPath: '/t/north/billing' },
      },
    ]);
  });

  it('asks for the portal the same way', async () => {
    const sent = answerBy(() => ({ status: 201, body: { url: 'https://pay.example.test/p/1' } }));
    await hostedPageFor(tenant, { page: 'portal' });
    expect(sent).toEqual([
      {
        method: 'POST',
        url: `${TENANT_PATH}/portal-sessions`,
        body: { returnPath: '/t/north/billing' },
      },
    ]);
  });

  it('refuses a page the browser must not go to, and passes on a conflict', async () => {
    answerBy(() => ({ status: 201, body: { url: 'javascript:alert(1)' } }));
    await expect(hostedPageFor(tenant, { page: 'portal' })).rejects.toMatchObject({
      status: 502,
    });
    answerBy(() => ({ status: 409, body: { title: 'Conflict', status: 409 } }));
    await expect(hostedPageFor(tenant, { page: 'checkout', plan: 'team' })).rejects.toMatchObject({
      status: 409,
    });
  });
});

describe('setCancelAtPeriodEnd', () => {
  it('cancels at the end of the period, or resumes', async () => {
    const sent = answerBy(() => ({ status: 200, body: { cancelAtPeriodEnd: true } }));
    await setCancelAtPeriodEnd(tenant, true);
    await setCancelAtPeriodEnd(tenant, false);
    expect(sent.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `POST ${TENANT_PATH}/subscription/cancel`,
      `POST ${TENANT_PATH}/subscription/resume`,
    ]);
  });
});

describe('subscribeByEmail and unsubscribeByEmail', () => {
  it("sends the language and the tenancy service's name of the tenant, never an address", async () => {
    const sent = answerBy(() => ({
      status: 200,
      body: { subscribed: true, address: 'alice@example.test', locale: 'de' },
    }));
    expect(await subscribeByEmail(tenant, { locale: 'de' })).toEqual({
      subscribed: true,
      address: 'alice@example.test',
      locale: 'de',
    });
    expect(sent).toEqual([
      {
        method: 'PUT',
        url: 'http://notification.example.test/tenants/0a0a0a0a-0000-4000-8000-00000000000a/email-subscription',
        body: { locale: 'de', tenantName: 'North' },
      },
    ]);
  });

  it('sends a name the service accepts, without control or bidirectional characters', async () => {
    const sent = answerBy(() => ({
      status: 200,
      body: { subscribed: true, address: 'alice@example.test', locale: 'en' },
    }));
    const name = `North${String.fromCharCode(0x07)}Hub${String.fromCharCode(0x202e)}`;
    await subscribeByEmail({ ...tenant, name }, { locale: 'en' });
    expect(sent[0]?.body).toEqual({ locale: 'en', tenantName: 'North Hub' });
    expect(emailTenantName(String.fromCharCode(0x202e))).toBe('-');
    expect(emailTenantName(`We${String.fromCharCode(0x200f, 0x200b)}st`)).toBe('West');
  });

  it('passes on a refusal for an account without a verified address (422)', async () => {
    answerBy(() => ({ status: 422, body: { title: 'Unprocessable', status: 422 } }));
    await expect(subscribeByEmail(tenant, { locale: 'en' })).rejects.toMatchObject({ status: 422 });
  });

  it('unsubscribes with a DELETE', async () => {
    const sent = answerBy(() => ({ status: 204 }));
    await unsubscribeByEmail(tenant);
    expect(sent).toEqual([
      {
        method: 'DELETE',
        url: 'http://notification.example.test/tenants/0a0a0a0a-0000-4000-8000-00000000000a/email-subscription',
        body: undefined,
      },
    ]);
  });
});
