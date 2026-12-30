import type { ReactNode } from 'react';
import { SecuritySettings } from '../../../../_settings/security-page.tsx';
import { settingsTenant } from '../../../../_settings/viewer.ts';

export default async function TenantSecurityPage({
  params,
}: {
  readonly params: Promise<{ tenantSlug: string }>;
}): Promise<ReactNode> {
  await settingsTenant((await params).tenantSlug, 'security');
  return <SecuritySettings />;
}
