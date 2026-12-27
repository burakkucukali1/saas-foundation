import { afterEach, describe, expect, it, vi } from 'vitest';

// The backend-for-frontend's member calls (docs/adr/0024): which service is asked what, in which
// order, and what happens when a step is refused. The runtime and the token are stubbed and each
// HTTP answer is given here; the services are tested in services/.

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
      logger: { error: () => undefined, warn: () => undefined, info: () => undefined },
    }),
}));

const { addMember, changeMemberRole, membersOf, removeMember } =
  await import('../src/server/tenant-data.ts');

const tenant = { id: '0a0a0a0a-0000-4000-8000-00000000000a', slug: 'north', name: 'North' };
const TENANCY = `http://tenancy.example.test/tenants/${tenant.id}`;
const ACCESS = `http://access.example.test/v1/tenants/${tenant.id}`;
const BOB = 'b0b00000-0000-4000-8000-000000000002';
const READERS = '0c000000-0000-4000-8000-000000000001';
const WRITERS = '0c000000-0000-4000-8000-000000000002';

interface Sent {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

/** Answers each request with `route(method, url)`, and records what was sent. */
function serve(route: (method: string, url: string) => { status: number; body?: unknown }): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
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
            body: { items: [{ subject: BOB, since: '2026-12-27T10:00:00.000Z' }] },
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
          roles: [{ kind: 'tenant', roleId: READERS }],
        },
      ],
    });
  });

  it('hides the panel when either service refuses the user (403)', async () => {
    serve((_method, url) =>
      url.startsWith(ACCESS)
        ? { status: 403, body: { status: 403 } }
        : { status: 200, body: { items: [] } },
    );
    expect(await membersOf(tenant)).toBe('hidden');
  });

  it('hides the panel when the tenancy service refuses the members (403) too', async () => {
    serve((_method, url) =>
      url.startsWith(TENANCY)
        ? { status: 403, body: { status: 403 } }
        : { status: 200, body: { items: [] } },
    );
    expect(await membersOf(tenant)).toBe('hidden');
  });

  it('passes any other failure on, so the page reports it', async () => {
    serve(() => ({ status: 500, body: { status: 500 } }));
    await expect(membersOf(tenant)).rejects.toMatchObject({ status: 500 });
  });
});

describe('addMember', () => {
  const role = { kind: 'tenant', roleId: READERS } as const;

  it('adds the membership, then gives the role', async () => {
    const sent = serve((method) => ({
      status: method === 'POST' ? 201 : 200,
      body: {
        ...(assignment(A1, role) as object),
        subject: BOB,
        since: '2026-12-27T10:00:00.000Z',
      },
    }));
    await addMember(tenant, { subject: BOB, role });
    expect(sent.map(({ method, url, body }) => ({ method, url, body }))).toEqual([
      { method: 'POST', url: `${TENANCY}/members`, body: { subject: BOB } },
      { method: 'POST', url: `${ACCESS}/assignments`, body: { subject: BOB, role } },
    ]);
  });

  it('takes the membership back when the role cannot be given, and passes the refusal on', async () => {
    const sent = serve((method, url) => {
      if (url.startsWith(ACCESS)) return { status: 403, body: { status: 403 } };
      return method === 'DELETE'
        ? { status: 204 }
        : { status: 201, body: { subject: BOB, since: '2026-12-27T10:00:00.000Z' } };
    });
    await expect(addMember(tenant, { subject: BOB, role })).rejects.toMatchObject({ status: 403 });
    expect(sent.at(-1)).toMatchObject({ method: 'DELETE', url: `${TENANCY}/members/${BOB}` });
  });

  it('passes the refusal on when taking the membership back fails as well', async () => {
    const sent = serve((method, url) => {
      if (url.startsWith(ACCESS)) return { status: 403, body: { status: 403 } };
      return method === 'DELETE'
        ? { status: 503, body: { status: 503 } }
        : { status: 201, body: { subject: BOB, since: '2026-12-27T10:00:00.000Z' } };
    });
    await expect(addMember(tenant, { subject: BOB, role })).rejects.toMatchObject({ status: 403 });
    expect(sent.map(({ method }) => method)).toEqual(['POST', 'POST', 'DELETE']);
  });

  it('gives no role when the membership is refused (the plan’s limit: 409)', async () => {
    const sent = serve(() => ({ status: 409, body: { status: 409 } }));
    await expect(addMember(tenant, { subject: BOB, role })).rejects.toMatchObject({ status: 409 });
    expect(sent).toHaveLength(1);
  });
});

/** Bob is a member of North; the access service answers with `held`, and `write` for changes. */
function memberWith(
  held: unknown[],
  write: (method: string) => { status: number; body?: unknown },
): Sent[] {
  return serve((method, url) => {
    if (url.startsWith(TENANCY)) {
      return method === 'GET'
        ? { status: 200, body: { items: [{ subject: BOB, since: '2026-12-27T10:00:00.000Z' }] } }
        : { status: 204 };
    }
    return method === 'GET' ? { status: 200, body: { items: held } } : write(method);
  });
}

const calls = (sent: Sent[]): string[] => sent.map(({ method, url }) => `${method} ${url}`);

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
    );
    await changeMemberRole(tenant, BOB, { kind: 'tenant', roleId: WRITERS });
    expect(calls(sent)).toEqual([
      `GET ${TENANCY}/members`,
      `GET ${ACCESS}/assignments?subject=${BOB}&limit=500`,
      `POST ${ACCESS}/assignments`,
      `DELETE ${ACCESS}/assignments/${A1}`,
      `DELETE ${ACCESS}/assignments/${A2}`,
    ]);
  });

  it('keeps a role the member holds already, and stops at a refusal (the last owner: 409)', async () => {
    const sent = memberWith(
      [
        assignment(A1, { kind: 'system', key: 'owner' }),
        assignment(A2, { kind: 'tenant', roleId: READERS }),
      ],
      () => ({ status: 409, body: { status: 409 } }),
    );
    await expect(
      changeMemberRole(tenant, BOB, { kind: 'tenant', roleId: READERS }),
    ).rejects.toMatchObject({ status: 409 });
    expect(calls(sent)).toEqual([
      `GET ${TENANCY}/members`,
      `GET ${ACCESS}/assignments?subject=${BOB}&limit=500`,
      `DELETE ${ACCESS}/assignments/${A1}`,
    ]);
  });

  it('gives no role to a subject who is not a member (404)', async () => {
    const sent = memberWith([], () => ({ status: 201 }));
    await expect(
      changeMemberRole(tenant, 'fictional-stranger', { kind: 'tenant', roleId: READERS }),
    ).rejects.toMatchObject({ status: 404 });
    expect(calls(sent)).toEqual([`GET ${TENANCY}/members`]);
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
    );
    await removeMember(tenant, BOB);
    expect(calls(sent)).toEqual([
      `GET ${ACCESS}/assignments?subject=${BOB}&limit=500`,
      `DELETE ${ACCESS}/assignments/${A2}`,
      `DELETE ${ACCESS}/assignments/${A3}`,
      `DELETE ${ACCESS}/assignments/${A1}`,
      `DELETE ${TENANCY}/members/${BOB}`,
    ]);
  });

  it('keeps the membership when a role cannot be taken away (the last owner: 409)', async () => {
    const sent = memberWith([assignment(A1, { kind: 'system', key: 'owner' })], () => ({
      status: 409,
      body: { status: 409 },
    }));
    await expect(removeMember(tenant, BOB)).rejects.toMatchObject({ status: 409 });
    expect(sent.some(({ url }) => url.startsWith(TENANCY))).toBe(false);
  });
});
