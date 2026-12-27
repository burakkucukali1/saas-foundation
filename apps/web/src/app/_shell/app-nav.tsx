'use client';

import { NavLink, SidebarHeading } from '@workspace/ui';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { navigationOf, type NavTenant } from '../../lib/navigation.ts';

/** The sidebar's links: the app's pages, and those of the tenant shown now (or the first one). */
export function AppNav({
  tenants,
  signedIn,
}: {
  readonly tenants: readonly NavTenant[];
  readonly signedIn: boolean;
}): ReactNode {
  const t = useTranslations('layout');
  const { app, tenant } = navigationOf(usePathname(), tenants, signedIn);
  return (
    <>
      {app.map((item) => (
        <NavLink key={item.key} href={item.href} current={item.current}>
          {t(item.key)}
        </NavLink>
      ))}
      {tenant !== undefined && (
        <>
          <SidebarHeading>{tenant.name}</SidebarHeading>
          {tenant.items.map((item) => (
            <NavLink key={item.key} href={item.href} current={item.current}>
              {t(item.key)}
            </NavLink>
          ))}
        </>
      )}
    </>
  );
}
