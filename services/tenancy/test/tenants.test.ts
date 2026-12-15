import { describe, expect, it } from 'vitest';
import { TenantAccessDeniedError, tenantUseCases } from '../src/application/tenants.ts';
import { isTenantSlug } from '../src/domain/tenant.ts';
import { ALICE, ATLAS, BOB, BOREAS, MEMBERSHIPS, NOBODY } from './support/fixtures.ts';
import { inMemoryTenantDirectory } from './support/in-memory-tenant-directory.ts';

describe('tenant slugs (domain)', () => {
  it.each(['abc', 'atlas-works', 'a1-b2', 'x'.repeat(63)])('accepts %s', (slug) => {
    expect(isTenantSlug(slug)).toBe(true);
  });

  it.each(['', 'ab', '-atlas', 'atlas-', 'Atlas', 'atlas_works', 'atlas works', 'x'.repeat(64)])(
    'refuses %j',
    (slug) => {
      expect(isTenantSlug(slug)).toBe(false);
    },
  );
});

describe('tenant use cases (application, in-memory directory)', () => {
  const useCases = tenantUseCases({
    tenants: inMemoryTenantDirectory([ATLAS, BOREAS], MEMBERSHIPS),
  });

  it('gives a member their tenant', async () => {
    await expect(useCases.getTenant(BOB, BOREAS.slug)).resolves.toEqual(BOREAS);
  });

  it('denies a tenant to a user who is not a member, and an unknown tenant the same way', async () => {
    await expect(useCases.getTenant(BOB, ATLAS.slug)).rejects.toThrow(TenantAccessDeniedError);
    await expect(useCases.getTenant(BOB, 'no-such-tenant')).rejects.toThrow(
      TenantAccessDeniedError,
    );
    await expect(useCases.getTenant(BOB, 'Not A Slug')).rejects.toThrow(TenantAccessDeniedError);
  });

  it("lists a user's tenants by slug, up to the limit, and none for a user without any", async () => {
    await expect(useCases.listMyTenants(ALICE, 10)).resolves.toEqual([ATLAS, BOREAS]);
    await expect(useCases.listMyTenants(ALICE, 1)).resolves.toEqual([ATLAS]);
    await expect(useCases.listMyTenants(NOBODY, 10)).resolves.toEqual([]);
  });
});
