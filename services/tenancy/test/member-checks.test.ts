import { ServiceTokenUnavailableError, type ServiceTokens } from '@workspace/auth';
import { describe, expect, it } from 'vitest';
import {
  MemberHoldsRolesError,
  MembersForbiddenError,
  MembersUnavailableError,
  RoleNotAllowedError,
  RoleNotFoundError,
} from '../src/application/members.ts';
import { httpMemberChecks, MEMBERS_METER } from '../src/infrastructure/http-member-checks.ts';
import { ATLAS, BOB } from './support/fixtures.ts';

// The questions to the entitlement and access services, against a fake fetch: what is asked, with
// which token, and how each answer is read. The services' own answers are tested where they live.

/** This service's own token, as the client credentials grant would give it (docs/adr/0034). */
const SERVICE_TOKEN = 'service-token-of-tenancy';
const serviceTokens: ServiceTokens = { token: () => Promise.resolve(SERVICE_TOKEN) };

interface Asked {
  readonly url: string;
  readonly headers: Headers;
  readonly method: string;
  readonly body: unknown;
}

function fakeFetch(answer: () => Response | Promise<Response>): {
  fetch: typeof fetch;
  asked: Asked[];
} {
  const asked: Asked[] = [];
  const fetchFake: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
    asked.push({
      url,
      headers: new Headers(init?.headers),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    return Promise.resolve(answer());
  };
  return { fetch: fetchFake, asked };
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function checksWith(answer: () => Response | Promise<Response>, tokens = serviceTokens) {
  const fake = fakeFetch(answer);
  const checks = httpMemberChecks({
    accessUrl: 'http://access.example.test:3000/',
    entitlementUrl: 'http://entitlement.example.test:3000',
    serviceTokens: tokens,
    fetch: fake.fetch,
  });
  return { checks, asked: fake.asked };
}

const plan = (meters: unknown[]): unknown => ({
  plan: { key: 'free', name: 'Free' },
  features: [],
  meters,
});

describe('the member limit', () => {
  it('is the limit of the members meter, asked of the entitlement service with the caller’s token', async () => {
    const { checks, asked } = checksWith(() =>
      json(
        plan([
          { meter: 'api-calls', kind: 'monthly', limit: 1000, used: 3 },
          { meter: MEMBERS_METER, kind: 'gauge', limit: 3, used: 1 },
        ]),
      ),
    );
    await expect(checks.memberLimit('token-of-alice', ATLAS.id)).resolves.toBe(3);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.url).toBe(
      `http://entitlement.example.test:3000/tenants/${ATLAS.id}/entitlements`,
    );
    expect(asked[0]?.headers.get('authorization')).toBe('Bearer token-of-alice');
  });

  it('is none when the plan sets none, or has no members meter', async () => {
    const unlimited = checksWith(() =>
      json(plan([{ meter: MEMBERS_METER, kind: 'gauge', limit: null, used: 9 }])),
    );
    await expect(unlimited.checks.memberLimit('t', ATLAS.id)).resolves.toBeNull();
    const without = checksWith(() => json(plan([])));
    await expect(without.checks.memberLimit('t', ATLAS.id)).resolves.toBeNull();
  });
});

describe('reserving a member’s removal', () => {
  it("posts the subject and version to the access service, with this service's own token", async () => {
    const { checks, asked } = checksWith(() => new Response(null, { status: 204 }));
    await checks.beginRemoval(ATLAS.id, BOB, 7);
    expect(asked[0]?.url).toBe(`http://access.example.test:3000/v1/tenants/${ATLAS.id}/removals`);
    expect(asked[0]?.method).toBe('POST');
    expect(asked[0]?.body).toEqual({ subject: BOB, version: 7 });
    expect(asked[0]?.headers.get('authorization')).toBe(`Bearer ${SERVICE_TOKEN}`);
    expect(asked[0]?.headers.get('content-type')).toBe('application/json');
  });

  it('asks nothing, and fails closed, without a token of its own', async () => {
    const noTokens: ServiceTokens = {
      token: () => Promise.reject(new ServiceTokenUnavailableError('status 401')),
    };
    const { checks, asked } = checksWith(() => new Response(null, { status: 204 }), noTokens);
    await expect(checks.beginRemoval(ATLAS.id, BOB, 7)).rejects.toThrow(MembersUnavailableError);
    expect(asked).toEqual([]);
  });

  it("reads a refusal of its own token as a misconfiguration, not the caller's fault", async () => {
    for (const status of [401, 403]) {
      const { checks } = checksWith(() => json({ title: 'Refused' }, status));
      await expect(checks.beginRemoval(ATLAS.id, BOB, 7)).rejects.toThrow(MembersUnavailableError);
    }
  });

  it('reads a 409 as roles still held: nothing was reserved', async () => {
    const { checks } = checksWith(() => json({ detail: 'roles' }, 409));
    await expect(checks.beginRemoval(ATLAS.id, BOB, 7)).rejects.toThrow(MemberHoldsRolesError);
  });

  it('keeps a subject with unusual characters inside the body, not the path', async () => {
    const { checks, asked } = checksWith(() => new Response(null, { status: 204 }));
    await checks.beginRemoval(ATLAS.id, 'user/../x?y', 7);
    expect(new URL(asked[0]?.url ?? '').pathname).toBe(`/v1/tenants/${ATLAS.id}/removals`);
    expect(asked[0]?.body).toEqual({ subject: 'user/../x?y', version: 7 });
  });
});

describe('whether the caller may give a role', () => {
  const role = { kind: 'system', key: 'owner' } as const;

  it('is asked of the access service with the caller’s own token', async () => {
    const { checks, asked } = checksWith(() => new Response(null, { status: 204 }));
    await expect(checks.mayGiveRole('token-of-alice', ATLAS.id, role)).resolves.toBeUndefined();
    expect(asked).toHaveLength(1);
    expect(asked[0]?.url).toBe(
      `http://access.example.test:3000/v1/tenants/${ATLAS.id}/assignment-checks`,
    );
    expect(asked[0]?.method).toBe('POST');
    expect(asked[0]?.body).toEqual({ role });
    expect(asked[0]?.headers.get('authorization')).toBe('Bearer token-of-alice');
  });

  it.each([
    [403, RoleNotAllowedError],
    [404, RoleNotFoundError],
    // Anything but the one yes is no answer, a 200 too.
    [200, MembersUnavailableError],
    [401, MembersUnavailableError],
    [500, MembersUnavailableError],
  ])('reads status %i as a refusal of its own kind', async (status, error) => {
    const { checks } = checksWith(() => json({}, status));
    await expect(checks.mayGiveRole('t', ATLAS.id, role)).rejects.toThrow(error);
  });

  it('fails closed without an answer', async () => {
    const { checks } = checksWith(() => Promise.reject(new Error('connection refused')));
    await expect(checks.mayGiveRole('t', ATLAS.id, role)).rejects.toThrow(MembersUnavailableError);
  });
});

describe('an answer that is not one', () => {
  it.each([
    ['a refusal', () => json({ title: 'Forbidden' }, 403), MembersForbiddenError],
    ['an error', () => json({ title: 'Oops' }, 500), MembersUnavailableError],
    ['a 401', () => json({ title: 'Unauthorized' }, 401), MembersUnavailableError],
    ['a body out of shape', () => json({ meters: 'none', items: 'none' }), MembersUnavailableError],
    ['no JSON', () => new Response('not json', { status: 200 }), MembersUnavailableError],
    [
      'no answer at all',
      () => Promise.reject(new Error('connection refused')),
      MembersUnavailableError,
    ],
  ])('turns %s into an error, so the operation fails closed', async (_case, answer, error) => {
    const { checks } = checksWith(answer);
    await expect(checks.memberLimit('t', ATLAS.id)).rejects.toThrow(error);
    // The reservation is asked as the service: every refusal there is a misconfiguration (503).
    await expect(checks.beginRemoval(ATLAS.id, BOB, 7)).rejects.toThrow(
      error === MembersForbiddenError ? MembersUnavailableError : error,
    );
  });
});
