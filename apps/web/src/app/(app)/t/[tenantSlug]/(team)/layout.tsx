import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { currentUser } from '../../../../../server/session.ts';
import { permissionsOf, reportFailure, tenantBySlug } from '../../../../../server/tenant-data.ts';
import { PermissionsProvider } from '../../../../_shell/permissions.tsx';

// The pages about who works in a workspace: its members, roles and activity (docs/adr/0062). Each page
// checks the session and the membership itself; they learn here what the user may do (docs/adr/0058).
export default async function TeamLayout({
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
  return <PermissionsProvider held={[...held]}>{children}</PermissionsProvider>;
}
