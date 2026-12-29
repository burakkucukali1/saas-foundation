import { notFound, redirect } from 'next/navigation';
import { settingsHref, type SettingsScope, type SettingsSection } from '../../../lib/settings.ts';
import type { Tenant } from '../../../lib/tenant-schemas.ts';
import { currentUser, type SignedInUser } from '../../../server/session.ts';
import { tenantBySlug } from '../../../server/tenant-data.ts';

// Who may see a settings page. The proxy redirects browsers without a session cookie; these checks
// are the real ones.

/** The signed-in user, or the way to the login and back to the section. */
export async function settingsUser(
  scope: SettingsScope,
  section: SettingsSection,
): Promise<SignedInUser> {
  const user = await currentUser();
  if (user === undefined) {
    redirect(`/auth/login?returnTo=${encodeURIComponent(settingsHref(scope, section))}`);
  }
  return user;
}

/** The tenant of the section's address, for a member; anyone else gets "not found" (docs/adr/0010). */
export async function settingsTenant(
  tenantSlug: string,
  section: SettingsSection,
): Promise<{ readonly user: SignedInUser; readonly tenant: Tenant }> {
  const user = await settingsUser({ tenantSlug }, section);
  const tenant = await tenantBySlug(tenantSlug);
  if (tenant === undefined) notFound();
  return { user, tenant };
}
