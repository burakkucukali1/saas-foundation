import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { currentUser } from '../../../../../server/session.ts';
import { permissionsOf, reportFailure, tenantBySlug } from '../../../../../server/tenant-data.ts';
import { PermissionsProvider } from '../../../../_shell/permissions.tsx';
import { SettingsFrame } from '../../../_settings/settings-frame.tsx';

// The settings of a tenant and, from there, of the account (docs/adr/0050). Each page checks the
// session and the membership itself; here only so that "not found" has no settings around it. The
// pages below learn here what the user may do (docs/adr/0058).
export default async function TenantSettingsLayout({
  params,
  children,
}: {
  readonly params: Promise<{ tenantSlug: string }>;
  readonly children: ReactNode;
}): Promise<ReactNode> {
  const { tenantSlug } = await params;
  // Signed out, the page redirects to the login, and knows the way back.
  if ((await currentUser()) === undefined) return children;
  const tenant = await tenantBySlug(tenantSlug);
  if (tenant === undefined) notFound();
  // Without an answer the pages show nothing that needs a permission.
  const held = await permissionsOf(tenant).catch(async (error: unknown) => {
    await reportFailure('permissions failed', error);
    return new Set<string>();
  });
  return (
    <PermissionsProvider held={[...held]}>
      <SettingsFrame tenantSlug={tenantSlug}>{children}</SettingsFrame>
    </PermissionsProvider>
  );
}
