// Application layer: use cases. They depend on the domain and on ports (interfaces) that the
// infrastructure implements; never on Express, pg or other adapters.
import { isTenantSlug, type Tenant } from '../domain/tenant.ts';

/**
 * Port for reading tenants as one user sees them. Two implementations: PostgreSQL (infrastructure)
 * and in memory (tests). An implementation never returns a tenant the user is not a member of.
 */
export interface TenantDirectory {
  /** The tenant with this slug if `subject` is a member; undefined otherwise, also when it does not exist. */
  findForMember(subject: string, slug: string): Promise<Tenant | undefined>;
  /** The tenants `subject` is a member of, by slug, at most `limit`. */
  listForMember(subject: string, limit: number): Promise<Tenant[]>;
}

/**
 * The caller may not act for this tenant. Also used when the tenant does not exist, so that the
 * answer does not tell which slugs are taken.
 */
export class TenantAccessDeniedError extends Error {
  constructor() {
    super('Not a member of this tenant.');
    this.name = 'TenantAccessDeniedError';
  }
}

/** The declared return type of tenantUseCases, not a port: there is one implementation. */
export interface TenantUseCases {
  /** The tenant for a member; TenantAccessDeniedError for anyone else. */
  getTenant(subject: string, slug: string): Promise<Tenant>;
  listMyTenants(subject: string, limit: number): Promise<Tenant[]>;
}

export function tenantUseCases(dependencies: {
  readonly tenants: TenantDirectory;
}): TenantUseCases {
  return {
    async getTenant(subject, slug) {
      if (!isTenantSlug(slug)) throw new TenantAccessDeniedError();
      const tenant = await dependencies.tenants.findForMember(subject, slug);
      if (tenant === undefined) throw new TenantAccessDeniedError();
      return tenant;
    },
    listMyTenants(subject, limit) {
      return dependencies.tenants.listForMember(subject, limit);
    },
  };
}
