import type { ReactNode } from 'react';
import { ProfileSettings } from '../../../../_settings/profile-page.tsx';
import { settingsTenant } from '../../../../_settings/viewer.ts';

export default async function TenantProfilePage({
  params,
}: {
  readonly params: Promise<{ tenantSlug: string }>;
}): Promise<ReactNode> {
  const { user } = await settingsTenant((await params).tenantSlug, 'profile');
  return <ProfileSettings user={user} />;
}
