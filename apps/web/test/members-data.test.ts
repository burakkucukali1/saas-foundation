import { afterEach, describe, expect, it, vi } from 'vitest';

// The backend-for-frontend's member calls (docs/adr/0024): which service is asked what, in which
// order, and what happens when a step is refused. The runtime and the token are stubbed and each
// HTTP answer is given here; the services are tested in services/.

const warned = vi.hoisted((): unknown[][] => []);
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
      },
      logger: {
        error: () => undefined,
        warn: (...args: unknown[]) => warned.push(args),
        info: () => undefined,
      },
    }),
}));

const {
  acceptInvitation,
  changeMemberRole,
  createTenant,
  invitationsOf,
  invite,
  membersOf,
  permissionsOf,
  sidebarPermissions,
  removeMember,
  resendInvitation,
  withdrawInvitation,
} = await import('../src/server/tenant-data.ts');

const tenant = { id: '0a0a0a0a-0000-4000-8000-00000000000a', slug: 'north', name: 'North' };
const TENANCY = `http://tenancy.example.test/tenants/${tenant.id}`;
const ACCESS = `http://access.example.test/v1/tenants/${tenant.id}`;
const PERMISSIONS = `${ACCESS}/permissions`;
const BOB = 'b0b00000-0000-4000-8000-000000000002';
const READERS = '0c000000-0000-4000-8000-000000000001';
const WRITERS = '0c000000-0000-4000-8000-000000000002';

interface Sent {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

/** Answers each request with `route(method, url)`, and records what was sent. */
/** The authorization header of each call, in order. */
const authorizations: (string | null)[] = [];

function serve(route: (method: string, url: string) => { status: number; body?: unknown }): Sent[] {
  const sent: Sent[] = [];
  authorizations.length = 0;
  vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    authorizations.push(new Headers(init?.headers).get('authorization'));
    sent.push({
      method,
      url,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    });
    const { status, body } = route(method, url);
    return Promise.resolve(
      new Response(body === undefined ? null : JSON.stringify(body), {
        status,
        headers: { 'content-type': status < 300 ? 'application/json' : 'application/problem+json' },
      }),
    );
  });
  return sent;
}

function assignment(id: string, role: unknown, resource?: unknown): unknown {
  return {
    id,
    subject: BOB,
    role,
    ...(resource === undefined ? {} : { resource }),
    createdAt: '2026-12-27T10:00:00.000Z',
  };
}

const A1 = 'a0000000-0000-4000-8000-000000000001';
const A2 = 'a0000000-0000-4000-8000-000000000002';
const A3 = 'a0000000-0000-4000-8000-000000000003';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('membersOf', () => {
  it('joins the members with the roles each holds tenant-wide', async () => {
    serve((_method, url) =>
      url.startsWith(TENANCY)
        ? {
            status: 200,
            body: {
              items: [
                {
                  subject: BOB,
                  since: '2026-12-27T10:00:00.000Z',
                  name: 'Bob Example',
                  email: 'bob@example.test',
                },
              ],
            },
          }
        : {
            status: 200,
            body: {
              items: [
                assignment(A1, { kind: 'tenant', roleId: READERS }),
                // Only for one resource: not the member's role in the tenant.
                assignment(A2, { kind: 'tenant', roleId: WRITERS }, { type: 'note', id: '7' }),
              ],
              hasMore: false,
            },
          },
    );
    expect(await membersOf(tenant)).toEqual({
      items: [
        {
          subject: BOB,
          since: '2026-12-27T10:00:00.000Z',
          name: 'Bob Example',
          email: 'bob@example.test',
          roles: [{ kind: 'tenant', roleId: READERS }],
        },
      ],
    });
  });

  it.each([TENANCY, ACCESS])('passes a refusal of %s on', async (service) => {
    serve((_method, url) =>
      url.startsWith(service)
        ? { status: 403, body: { status: 403 } }
        : { status: 200, body: { items: [] } },
    );
    await expect(membersOf(tenant)).rejects.toMatchObject({ status: 403 });
  });

  it('passes any other failure on, so the page reports it', async () => {
    serve(() => ({ status: 500, body: { status: 500 } }));
    await expect(membersOf(tenant)).rejects.toMatchObject({ status: 500 });
  });
});

describe('permissionsOf (docs/adr/0057)', () => {
  it('asks the access service, with the user’s token, what the user may do', async () => {
    const sent = serve(() => ({
      status: 200,
      body: { permissions: ['access.roles.read', 'tenancy.members.read'] },
    }));
    const permissions = await permissionsOf(tenant);
    expect([...permissions]).toEqual(['access.roles.read', 'tenancy.members.read']);
    expect(calls(sent)).toEqual([`GET ${ACCESS}/permissions`]);
    expect(authorizations).toEqual(['Bearer fictional-token']);
  });

  it('passes a failure on instead of answering with permissions', async () => {
    serve(() => ({ status: 503, body: { status: 503 } }));
    await expect(permissionsOf(tenant)).rejects.toMatchObject({ status: 503 });
  });

  it('leaves the sidebar without them, rather than the page, after a failure or a long wait', async () => {
    serve(() => ({ status: 200, body: { permissions: ['audit.records.read'] } }));
    expect(await sidebarPermissions(tenant)).toEqual(new Set(['audit.records.read']));
    serve(() => ({ status: 503, body: { status: 503 } }));
    warned.length = 0;
    expect(await sidebarPermissions(tenant)).toBeUndefined();
    expect(warned).toEqual([[{ error: 'ApiError', status: 503 }, 'sidebar permissions failed']]);
    vi.stubGlobal('fetch', () => new Promise(() => undefined));
    expect(await sidebarPermissions(tenant, 5)).toBeUndefined();
  });
});

describe('invitations', () => {
  const INVITATION = 'e0000000-0000-4000-8000-000000000001';
  const pending = {
    id: INVITATION,
    email: 'bob@example.test',
    invitedBy: 'a11ce000-0000-4000-8000-000000000001',
    createdAt: '2026-12-27T10:00:00.000Z',
    expiresAt: '2027-01-03T10:00:00.000Z',
  };

  it('invites through the tenancy service only, with the address and the language', async () => {
    const sent = serve(() => ({ status: 201, body: pending }));
    await invite(tenant, { email: 'bob@example.test', locale: 'de' });
    expect(sent.map(({ method, url, body }) => ({ method, url, body }))).toEqual([
      {
        method: 'POST',
        url: `${TENANCY}/invitations`,
        body: { email: 'bob@example.test', locale: 'de' },
      },
    ]);
  });

  it('sends the role to offer, and lists it with the invitation', async () => {
    const role = { kind: 'tenant', roleId: READERS } as const;
    const sent = serve((method) =>
      method === 'GET'
        ? { status: 200, body: { items: [{ ...pending, role }, pending] } }
        : { status: 201, body: pending },
    );
    await invite(tenant, { email: 'bob@example.test', locale: 'en', role });
    expect(sent[0]?.body).toEqual({ email: 'bob@example.test', locale: 'en', role });
    expect((await invitationsOf(tenant)).items.map((each) => each.role)).toEqual([role, undefined]);
  });

  it('passes a refusal on (an open invitation already, or the plan’s limit: 409)', async () => {
    serve(() => ({ status: 409, body: { status: 409 } }));
    await expect(invite(tenant, { email: 'bob@example.test', locale: 'en' })).rejects.toMatchObject(
      { status: 409 },
    );
  });

  it('lists and withdraws the tenant’s open invitations', async () => {
    const sent = serve((method) =>
      method === 'GET' ? { status: 200, body: { items: [pending] } } : { status: 204 },
    );
    expect((await invitationsOf(tenant)).items.map((each) => each.email)).toEqual([
      'bob@example.test',
    ]);
    await withdrawInvitation(tenant, INVITATION);
    expect(calls(sent)).toEqual([
      `GET ${TENANCY}/invitations`,
      `DELETE ${TENANCY}/invitations/${INVITATION}`,
    ]);
  });

  it('sends an invitation again through the tenancy service, in the language asked for', async () => {
    const sent = serve(() => ({ status: 201, body: pending }));
    await resendInvitation(tenant, INVITATION, { locale: 'tr' });
    expect(sent).toEqual([
      {
        method: 'POST',
        url: `${TENANCY}/invitations/${INVITATION}/resend`,
        body: { locale: 'tr' },
      },
    ]);
  });

  it('accepts with the token and answers the tenant joined', async () => {
    const sent = serve(() => ({ status: 200, body: tenant }));
    await expect(acceptInvitation('fictional-token-of-a-link')).resolves.toEqual(tenant);
    expect(sent).toEqual([
      {
        method: 'POST',
        url: 'http://tenancy.example.test/invitations/accept',
        body: { token: 'fictional-token-of-a-link' },
      },
    ]);
  });

  it('passes a refused acceptance on (another address: 403)', async () => {
    serve(() => ({ status: 403, body: { status: 403 } }));
    await expect(acceptInvitation('fictional-token-of-a-link')).rejects.toMatchObject({
      status: 403,
    });
  });
});

describe('createTenant (docs/adr/0039)', () => {
  const request = { slug: 'north', name: 'North', locale: 'de' } as const;

  it('asks the tenancy service with the user’s token, and answers the tenant made', async () => {
    const sent = serve(() => ({ status: 201, body: tenant }));
    await expect(createTenant(request)).resolves.toEqual(tenant);
    expect(sent).toEqual([
      { method: 'POST', url: 'http://tenancy.example.test/tenants', body: request },
    ]);
    expect(authorizations).toEqual(['Bearer fictional-token']);
  });

  it('passes a refusal on (a tenant already: 409)', async () => {
    serve(() => ({ status: 409, body: { status: 409 } }));
    await expect(createTenant(request)).rejects.toMatchObject({ status: 409 });
  });
});

/** Another owner of North, as a tenant made before docs/adr/0057 may have. */
const OTHER_OWNER = {
  id: 'a0000000-0000-4000-8000-000000000009',
  subject: 'a11ce000-0000-4000-8000-000000000001',
  role: { kind: 'system', key: 'owner' },
};

/**
 * Bob is a member of North; the access service answers with `held` for him, with the `others` too
 * for the whole tenant, and with `write` for changes.
 */
function memberWith(
  held: unknown[],
  write: (method: string) => { status: number; body?: unknown },
  others: unknown[] = [],
  permissions = ['access.assignments.manage', 'tenancy.members.manage'],
): Sent[] {
  return serve((method, url) => {
    if (url.startsWith(TENANCY)) {
      return method === 'GET'
        ? { status: 200, body: { items: [{ subject: BOB, since: '2026-12-27T10:00:00.000Z' }] } }
        : { status: 204 };
    }
    if (method !== 'GET') return write(method);
    if (url === PERMISSIONS) return { status: 200, body: { permissions } };
    const items = url.includes('subject=') ? held : [...held, ...others];
    return { status: 200, body: { items } };
  });
}

const calls = (sent: Sent[]): string[] => sent.map(({ method, url }) => `${method} ${url}`);

describe('changing and removing members without the permissions for it', () => {
  const owner = [assignment(A1, { kind: 'system', key: 'owner' })];
  const reader = { kind: 'tenant', roleId: READERS } as const;
  it.each([
    ['a role change', [], () => changeMemberRole(tenant, BOB, reader)],
    ['a removal', [], () => removeMember(tenant, BOB)],
    [
      'a removal by who manages only roles',
      ['access.assignments.manage'],
      () => removeMember(tenant, BOB),
    ],
  ] as const)('refuses %s with 403 before any step, also for the owner', async (...row) => {
    const [, permissions, change] = row;
    const sent = memberWith(owner, () => ({ status: 204 }), [], [...permissions]);
    await expect(change()).rejects.toMatchObject({ status: 403 });
    expect(calls(sent)).toEqual([`GET ${PERMISSIONS}`]);
  });
});

describe('changeMemberRole', () => {
  it('gives the new role first, then takes the other tenant-wide ones away', async () => {
    const sent = memberWith(
      [
        assignment(A1, { kind: 'tenant', roleId: READERS }),
        assignment(A2, { kind: 'system', key: 'owner' }),
        assignment(A3, { kind: 'tenant', roleId: READERS }, { type: 'note', id: '7' }),
      ],
      (method) =>
        method === 'POST'
          ? { status: 201, body: assignment(A1, { kind: 'tenant', roleId: WRITERS }) }
          : { status: 204 },
      [OTHER_OWNER],
    );
    await changeMemberRole(tenant, BOB, { kind: 'tenant', roleId: WRITERS });
    expect(calls(sent)).toEqual([
      `GET ${PERMISSIONS}`,
      `GET ${TENANCY}/members`,
      `GET ${ACCESS}/assignments?subject=${BOB}&limit=500`,
      `GET ${ACCESS}/assignments?limit=500`,
      `POST ${ACCESS}/assignments`,
      `DELETE ${ACCESS}/assignments/${A1}`,
      `DELETE ${ACCESS}/assignments/${A2}`,
    ]);
  });

  it('changes nothing when the member is the only owner (409)', async () => {
    const sent = memberWith([assignment(A1, { kind: 'system', key: 'owner' })], () => ({
      status: 204,
    }));
    await expect(
      changeMemberRole(tenant, BOB, { kind: 'tenant', roleId: READERS }),
    ).rejects.toMatchObject({ status: 409, problem: { code: 'last-owner' } });
    expect(sent.every(({ method }) => method === 'GET')).toBe(true);
  });

  it('does not count an owner role of one resource as another owner', async () => {
    const sent = memberWith(
      [assignment(A1, { kind: 'system', key: 'owner' })],
      () => ({ status: 204 }),
      [{ ...OTHER_OWNER, resource: { type: 'note', id: '7' } }],
    );
    await expect(
      changeMemberRole(tenant, BOB, { kind: 'tenant', roleId: READERS }),
    ).rejects.toMatchObject({ status: 409 });
    expect(sent.every(({ method }) => method === 'GET')).toBe(true);
  });

  it('leaves it to the access service when there may be more assignments than one page', async () => {
    const page = Array.from({ length: 499 }, (_, index) => ({
      ...OTHER_OWNER,
      subject: `fictional-${String(index)}`,
      role: { kind: 'tenant', roleId: READERS },
    }));
    const sent = memberWith(
      [assignment(A1, { kind: 'system', key: 'owner' })],
      (method) =>
        method === 'POST'
          ? { status: 201, body: assignment(A2, { kind: 'tenant', roleId: READERS }) }
          : { status: 204 },
      page,
    );
    await changeMemberRole(tenant, BOB, { kind: 'tenant', roleId: READERS });
    expect(calls(sent).at(-1)).toBe(`DELETE ${ACCESS}/assignments/${A1}`);
  });

  it('passes the refusal to make someone an owner on (403), and takes nothing away', async () => {
    const sent = memberWith([assignment(A1, { kind: 'tenant', roleId: READERS })], () => ({
      status: 403,
      body: { status: 403 },
    }));
    await expect(
      changeMemberRole(tenant, BOB, { kind: 'system', key: 'owner' }),
    ).rejects.toMatchObject({ status: 403 });
    expect(sent.some(({ method }) => method === 'DELETE')).toBe(false);
  });

  it('keeps a role the member holds already, and stops at a refusal of the access service', async () => {
    const sent = memberWith(
      [
        assignment(A1, { kind: 'system', key: 'owner' }),
        assignment(A2, { kind: 'tenant', roleId: READERS }),
      ],
      () => ({ status: 409, body: { status: 409 } }),
      [OTHER_OWNER],
    );
    await expect(
      changeMemberRole(tenant, BOB, { kind: 'tenant', roleId: READERS }),
    ).rejects.toMatchObject({ status: 409 });
    expect(calls(sent)).toEqual([
      `GET ${PERMISSIONS}`,
      `GET ${TENANCY}/members`,
      `GET ${ACCESS}/assignments?subject=${BOB}&limit=500`,
      `GET ${ACCESS}/assignments?limit=500`,
      `DELETE ${ACCESS}/assignments/${A1}`,
    ]);
  });

  it('gives no role to a subject who is not a member (404)', async () => {
    const sent = memberWith([], () => ({ status: 201 }));
    await expect(
      changeMemberRole(tenant, 'fictional-stranger', { kind: 'tenant', roleId: READERS }),
    ).rejects.toMatchObject({ status: 404 });
    expect(calls(sent)).toEqual([`GET ${PERMISSIONS}`, `GET ${TENANCY}/members`]);
  });
});

describe('removeMember', () => {
  it('takes every role away, in any scope and the owner role last, then removes the membership', async () => {
    const sent = memberWith(
      [
        assignment(A1, { kind: 'system', key: 'owner' }),
        assignment(A2, { kind: 'tenant', roleId: READERS }),
        assignment(A3, { kind: 'tenant', roleId: READERS }, { type: 'note', id: '7' }),
      ],
      () => ({ status: 204 }),
      [OTHER_OWNER],
    );
    await removeMember(tenant, BOB);
    expect(calls(sent)).toEqual([
      `GET ${PERMISSIONS}`,
      `GET ${ACCESS}/assignments?subject=${BOB}&limit=500`,
      `GET ${ACCESS}/assignments?limit=500`,
      `DELETE ${ACCESS}/assignments/${A2}`,
      `DELETE ${ACCESS}/assignments/${A3}`,
      `DELETE ${ACCESS}/assignments/${A1}`,
      `DELETE ${TENANCY}/members/${BOB}`,
    ]);
  });

  it('takes nothing away from the only owner (409), their other roles included', async () => {
    const sent = memberWith(
      [
        assignment(A1, { kind: 'system', key: 'owner' }),
        assignment(A2, { kind: 'tenant', roleId: READERS }),
      ],
      () => ({ status: 204 }),
    );
    await expect(removeMember(tenant, BOB)).rejects.toMatchObject({
      status: 409,
      problem: { code: 'last-owner' },
    });
    expect(sent.every(({ method }) => method === 'GET')).toBe(true);
  });

  it('keeps the membership when a role cannot be taken away (409)', async () => {
    const sent = memberWith([assignment(A1, { kind: 'tenant', roleId: READERS })], () => ({
      status: 409,
      body: { status: 409 },
    }));
    await expect(removeMember(tenant, BOB)).rejects.toMatchObject({ status: 409 });
    expect(sent.some(({ url }) => url.startsWith(TENANCY))).toBe(false);
  });
});
