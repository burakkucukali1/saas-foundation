import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { currentUser } from '../../../../../server/session.ts';
import { tenantBySlug } from '../../../../../server/tenant-data.ts';
import { SettingsFrame } from '../../../_settings/settings-frame.tsx';

// The settings of a tenant and, from there, of the account (docs/adr/0050). Each page checks the
// session and the membership itself; here only so that "not found" has no settings around it.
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
  if ((await tenantBySlug(tenantSlug)) === undefined) notFound();
  return <SettingsFrame tenantSlug={tenantSlug}>{children}</SettingsFrame>;
}
