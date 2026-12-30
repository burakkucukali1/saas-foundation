import { notFound, redirect } from 'next/navigation';
import type { Tenant } from '../../../../lib/tenant-schemas.ts';
import { currentUser, type SignedInUser } from '../../../../server/session.ts';
import { tenantBySlug } from '../../../../server/tenant-data.ts';

/**
 * Who may see a tenant's page: its members. A visitor goes to the login and back to `returnTo`; anyone
 * else gets "not found", whether the tenant exists or not (docs/adr/0010). The proxy redirects
 * browsers without a session cookie; this check is the real one.
 */
export async function tenantViewer(
  tenantSlug: string,
  returnTo: string,
): Promise<{ readonly user: SignedInUser; readonly tenant: Tenant }> {
  const user = await currentUser();
  if (user === undefined) redirect(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`);
  const tenant = await tenantBySlug(tenantSlug);
  if (tenant === undefined) notFound();
  return { user, tenant };
}
