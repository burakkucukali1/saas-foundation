import type { TenantDirectory } from '../../src/application/tenants.ts';
import type { Tenant } from '../../src/domain/tenant.ts';

/** Second implementation of the TenantDirectory port, for tests without a database. */
export function inMemoryTenantDirectory(
  tenants: readonly Tenant[],
  memberships: readonly { readonly tenantId: string; readonly subject: string }[],
): TenantDirectory {
  const ofMember = (subject: string): Tenant[] =>
    tenants
      .filter((tenant) =>
        memberships.some((m) => m.tenantId === tenant.id && m.subject === subject),
      )
      .sort((a, b) => a.slug.localeCompare(b.slug));
  return {
    findForMember(subject, slug) {
      return Promise.resolve(ofMember(subject).find((tenant) => tenant.slug === slug));
    },
    listForMember(subject, limit) {
      return Promise.resolve(ofMember(subject).slice(0, limit));
    },
  };
}
