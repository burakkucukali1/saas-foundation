import { ApiError } from '@workspace/web-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The backend-for-frontend's call to the entitlement service, with the runtime and the token
// stubbed and the HTTP answer given here (fetch); the service is tested in services/entitlement.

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
      },
    }),
}));

const { entitlementsOf } = await import('../src/server/tenant-data.ts');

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
