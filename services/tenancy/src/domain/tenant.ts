// Domain layer: business rules in plain TypeScript. No framework, database or I/O imports; the
// dependency rules (.dependency-cruiser.mjs) enforce that domain code imports only domain code.

/** A tenant's name in URLs: 3 to 63 lowercase letters, digits and inner hyphens (as in DNS labels). */
export const TENANT_SLUG = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

/** Where a tenant's data lives: the shared databases (pool) or its own (silo); docs/adr/0004. */
export const PLACEMENTS = ['pool', 'silo'] as const;
export type Placement = (typeof PLACEMENTS)[number];

export interface Tenant {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly placement: Placement;
  readonly createdAt: Date;
}

export function isTenantSlug(value: string): boolean {
  return TENANT_SLUG.test(value);
}
