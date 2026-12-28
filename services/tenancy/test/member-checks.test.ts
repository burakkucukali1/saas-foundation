import { describe, expect, it } from 'vitest';
import {
  MemberHoldsRolesError,
  MembersForbiddenError,
  MembersUnavailableError,
} from '../src/application/members.ts';
import { httpMemberChecks, MEMBERS_METER } from '../src/infrastructure/http-member-checks.ts';
import { ATLAS, BOB } from './support/fixtures.ts';

// The questions to the entitlement and access services, against a fake fetch: what is asked, with
// which token, and how each answer is read. The services' own answers are tested where they live.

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

function checksWith(answer: () => Response | Promise<Response>) {
  const fake = fakeFetch(answer);
  const checks = httpMemberChecks({
    accessUrl: 'http://access.example.test:3000/',
    entitlementUrl: 'http://entitlement.example.test:3000',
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
  it('posts the subject and version to the access service, with the caller’s token', async () => {
    const { checks, asked } = checksWith(() => new Response(null, { status: 204 }));
    await checks.beginRemoval('token-of-alice', ATLAS.id, BOB, 7);
    expect(asked[0]?.url).toBe(`http://access.example.test:3000/v1/tenants/${ATLAS.id}/removals`);
    expect(asked[0]?.method).toBe('POST');
    expect(asked[0]?.body).toEqual({ subject: BOB, version: 7 });
    expect(asked[0]?.headers.get('authorization')).toBe('Bearer token-of-alice');
    expect(asked[0]?.headers.get('content-type')).toBe('application/json');
  });

  it('reads a 409 as roles still held: nothing was reserved', async () => {
    const { checks } = checksWith(() => json({ detail: 'roles' }, 409));
    await expect(checks.beginRemoval('t', ATLAS.id, BOB, 7)).rejects.toThrow(MemberHoldsRolesError);
  });

  it('keeps a subject with unusual characters inside the body, not the path', async () => {
    const { checks, asked } = checksWith(() => new Response(null, { status: 204 }));
    await checks.beginRemoval('t', ATLAS.id, 'user/../x?y', 7);
    expect(new URL(asked[0]?.url ?? '').pathname).toBe(`/v1/tenants/${ATLAS.id}/removals`);
    expect(asked[0]?.body).toEqual({ subject: 'user/../x?y', version: 7 });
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
    await expect(checks.beginRemoval('t', ATLAS.id, BOB, 7)).rejects.toThrow(error);
  });
});
