import { describe, expect, it } from 'vitest';
import { AccessUnavailableError, createAccessClient, type AccessCheck } from '../src/index.ts';

const TENANT_A = '3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b01';
const TENANT_B = '7c6b5a49-3827-4e16-9d05-f4e3d2c1b002';

interface Call {
  readonly url: string;
  readonly authorization: string | null;
  readonly body: unknown;
}

/** A fake access service: answers from `allowed`, records every request. */
function fakeAccess(allowed: (call: Call) => boolean | Response) {
  const calls: Call[] = [];
  const fetchDecision: typeof fetch = (input, init) => {
    const headers = new Headers(init?.headers);
    const call = {
      url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      authorization: headers.get('authorization'),
      body: JSON.parse(typeof init?.body === 'string' ? init.body : 'null') as unknown,
    };
    calls.push(call);
    const answer = allowed(call);
    return Promise.resolve(
      answer instanceof Response ? answer : Response.json({ allowed: answer }, { status: 200 }),
    );
  };
  return { calls, fetchDecision };
}

function check(overrides: Partial<AccessCheck> = {}): AccessCheck {
  return {
    token: 'token-of-user-a',
    subject: 'user-a',
    tenantId: TENANT_A,
    permission: 'access.roles.read',
    ...overrides,
  };
}

describe('createAccessClient', () => {
  it('asks the versioned decision endpoint with the caller token, and caches the answer', async () => {
    const { calls, fetchDecision } = fakeAccess(() => true);
    const client = createAccessClient({ baseUrl: 'http://access.test/', fetch: fetchDecision });
    expect(await client.isAllowed(check())).toBe(true);
    expect(await client.isAllowed(check())).toBe(true);
    expect(calls).toEqual([
      {
        url: `http://access.test/v1/tenants/${TENANT_A}/decisions`,
        authorization: 'Bearer token-of-user-a',
        body: { permission: 'access.roles.read' },
      },
    ]);
  });

  it('caches denials too, and keeps answers apart per subject, tenant, permission and resource', async () => {
    const { calls, fetchDecision } = fakeAccess((call) => call.url.includes(TENANT_A));
    const client = createAccessClient({ baseUrl: 'http://access.test', fetch: fetchDecision });
    const checks = [
      check(),
      check({ subject: 'user-b', token: 'token-of-user-b' }),
      check({ tenantId: TENANT_B }),
      check({ permission: 'access.roles.manage' }),
      check({ resource: { type: 'note', id: 'n-1' } }),
      check({ resource: { type: 'note', id: 'n-2' } }),
    ];
    const first = await Promise.all(checks.map((each) => client.isAllowed(each)));
    const second = await Promise.all(checks.map((each) => client.isAllowed(each)));
    expect(first).toEqual([true, true, false, true, true, true]);
    expect(second).toEqual(first);
    expect(calls).toHaveLength(checks.length);
    expect(calls[4]?.body).toEqual({
      permission: 'access.roles.read',
      resource: { type: 'note', id: 'n-1' },
    });
  });

  it('asks again once the time to live has passed', async () => {
    let time = 0;
    const { calls, fetchDecision } = fakeAccess(() => true);
    const client = createAccessClient({
      baseUrl: 'http://access.test',
      fetch: fetchDecision,
      cacheTtlMs: 1000,
      now: () => time,
    });
    await client.isAllowed(check());
    time = 999;
    await client.isAllowed(check());
    time = 1000;
    await client.isAllowed(check());
    expect(calls).toHaveLength(2);
  });

  it('forgets one subject, one tenant or everything', async () => {
    const { calls, fetchDecision } = fakeAccess(() => true);
    const client = createAccessClient({ baseUrl: 'http://access.test', fetch: fetchDecision });
    const userA = check();
    const userB = check({ subject: 'user-b', token: 'token-of-user-b' });
    const otherTenant = check({ tenantId: TENANT_B, token: 'token-of-user-a-elsewhere' });
    const askAll = () => Promise.all([userA, userB, otherTenant].map((c) => client.isAllowed(c)));
    const askedSince = (from: number) => calls.slice(from).map((call) => call.authorization);
    await askAll();
    expect(client.size).toBe(3);

    client.forgetSubject(TENANT_A, 'user-a');
    await askAll();
    expect(askedSince(3)).toEqual(['Bearer token-of-user-a']);

    client.forgetTenant(TENANT_A);
    await askAll();
    expect(askedSince(4)).toEqual(['Bearer token-of-user-a', 'Bearer token-of-user-b']);

    client.forgetAll();
    expect(client.size).toBe(0);
    await askAll();
    expect(calls).toHaveLength(9);
  });

  it('does not cache an answer that was in flight when it was forgotten', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const client = createAccessClient({
      baseUrl: 'http://access.test',
      fetch: async () => {
        calls += 1;
        await gate;
        return Response.json({ allowed: true });
      },
    });
    const inFlight = client.isAllowed(check());
    client.forgetSubject(TENANT_A, 'user-a');
    release();
    expect(await inFlight).toBe(true);
    expect(client.size).toBe(0);
    await client.isAllowed(check());
    expect(calls).toBe(2);
  });

  it('keeps at most maxEntries decisions, dropping the oldest', async () => {
    const { calls, fetchDecision } = fakeAccess(() => true);
    const client = createAccessClient({
      baseUrl: 'http://access.test',
      fetch: fetchDecision,
      maxEntries: 2,
    });
    for (const subject of ['a', 'b', 'c']) {
      await client.isAllowed(check({ subject, token: `token-of-${subject}` }));
    }
    expect(client.size).toBe(2);
    await client.isAllowed(check({ subject: 'c', token: 'token-of-c' }));
    await client.isAllowed(check({ subject: 'a', token: 'token-of-a' }));
    // c was still cached; a, the oldest, had been dropped.
    expect(calls.slice(3).map((call) => call.authorization)).toEqual(['Bearer token-of-a']);
  });

  it('forgets a subject whatever the case of the tenant id it was asked with', async () => {
    const { calls, fetchDecision } = fakeAccess(() => true);
    const client = createAccessClient({ baseUrl: 'http://access.test', fetch: fetchDecision });
    const upper = check({ tenantId: TENANT_A.toUpperCase() });
    await client.isAllowed(upper);
    await client.isAllowed(upper);
    expect(calls).toHaveLength(1);
    // Events carry tenant ids in lower case.
    client.forgetSubject(TENANT_A, 'user-a');
    await client.isAllowed(upper);
    expect(calls).toHaveLength(2);
  });

  it.each([
    ['a tenant that is not a UUID', { tenantId: 'tenant\nuser-b' }],
    ['a subject with a newline', { subject: 'user-a\naccess.roles.read' }],
  ])('caches nothing for %s', async (_case, overrides) => {
    const { calls, fetchDecision } = fakeAccess(() => true);
    const client = createAccessClient({ baseUrl: 'http://access.test', fetch: fetchDecision });
    await client.isAllowed(check(overrides));
    await client.isAllowed(check(overrides));
    expect(calls).toHaveLength(2);
    expect(client.size).toBe(0);
  });

  it('fails closed when the access service does not answer in time', async () => {
    const client = createAccessClient({
      baseUrl: 'http://access.test',
      timeoutMs: 20,
      fetch: (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        }),
    });
    await expect(client.isAllowed(check())).rejects.toThrow(AccessUnavailableError);
    expect(client.size).toBe(0);
  });

  it.each([
    ['a status other than 200', () => new Response('nope', { status: 500 })],
    ['a refused token', () => new Response(null, { status: 401 })],
    ['a body that is not a decision', () => Response.json({ allowed: 'yes' })],
    ['a body that is not JSON', () => new Response('<html>', { status: 200 })],
  ])('fails closed on %s and caches nothing', async (_case, answer) => {
    const { fetchDecision } = fakeAccess(answer);
    const client = createAccessClient({ baseUrl: 'http://access.test', fetch: fetchDecision });
    await expect(client.isAllowed(check())).rejects.toThrow(AccessUnavailableError);
    expect(client.size).toBe(0);
  });

  it('fails closed when the access service cannot be reached', async () => {
    const client = createAccessClient({
      baseUrl: 'http://access.test',
      fetch: () => Promise.reject(new TypeError('fetch failed')),
    });
    await expect(client.isAllowed(check())).rejects.toThrow(AccessUnavailableError);
  });
});
