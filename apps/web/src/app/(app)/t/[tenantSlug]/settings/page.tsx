import { redirect } from 'next/navigation';
import { settingsHref } from '../../../../../lib/settings.ts';

/** /t/{slug}/settings is its first section. */
export default async function TenantSettingsPage({
  params,
}: {
  readonly params: Promise<{ tenantSlug: string }>;
}): Promise<never> {
  redirect(settingsHref({ tenantSlug: (await params).tenantSlug }, 'general'));
}
