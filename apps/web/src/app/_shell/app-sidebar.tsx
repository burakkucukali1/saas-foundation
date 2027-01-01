'use client';

import {
  Avatar,
  AvatarFallback,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@workspace/ui';
import { TenantSwitcher } from '@workspace/web-core/tenant-switcher';
import {
  Boxes,
  CreditCard,
  FolderKanban,
  History,
  House,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Settings,
  Users,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useId, type ReactNode } from 'react';
import { initialsOf } from '../../lib/initials.ts';
import {
  APP_HOME,
  navigationOf,
  tenantHref,
  type NavItem,
  type NavItemKey,
  type NavTenant,
} from '../../lib/navigation.ts';
import { Can } from './permissions.tsx';
import { TenantPermissions, type HeldPermissions } from './tenant-permissions.tsx';
import { UpgradeLink } from './upgrade-link.tsx';

const ICONS: Readonly<Record<NavItemKey, LucideIcon>> = {
  home: House,
  overview: LayoutDashboard,
  projects: FolderKanban,
  members: Users,
  roles: KeyRound,
  activity: History,
  billing: CreditCard,
  settings: Settings,
};

/** A link to a page, marked when it is the one shown. */
function NavLink({ item }: { readonly item: NavItem }): ReactNode {
  const t = useTranslations('layout');
  const Icon = ICONS[item.key];
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={item.current} tooltip={t(item.key)}>
        <Link href={item.href} aria-current={item.current ? 'page' : undefined}>
          <Icon aria-hidden="true" />
          <span>{t(item.key)}</span>
        </Link>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

/**
 * The sidebar's content (docs/adr/0051), for the column and the phone's sheet alike: the logo, the
 * workspace and the choice of another, the links in groups, and at the bottom an upgrade and signing
 * out.
 */
export function AppSidebar({
  tenants,
  signedIn,
  permissions,
}: {
  readonly tenants: readonly NavTenant[];
  readonly signedIn: boolean;
  /** What the viewer may do in the workspace of the page that was loaded; missing without an answer. */
  readonly permissions?: HeldPermissions;
}): ReactNode {
  const t = useTranslations('layout');
  const app = useTranslations('app');
  const id = useId();
  const { tenant, groups } = navigationOf(usePathname(), tenants, signedIn);
  const links = (
    <SidebarContent aria-label={t('navigation')}>
      {groups.map((group) => (
        <SidebarGroup key={group.key} aria-labelledby={`${id}-${group.key}`}>
          <SidebarGroupLabel id={`${id}-${group.key}`}>
            {t(`groups.${group.key}`)}
          </SidebarGroupLabel>
          <SidebarMenu>
            {group.items.map((item) => (
              <Can key={item.key} all={item.needs === undefined ? [] : [item.needs]}>
                <NavLink item={item} />
              </Can>
            ))}
          </SidebarMenu>
        </SidebarGroup>
      ))}
    </SidebarContent>
  );
  return (
    <>
      <SidebarHeader>
        <SidebarMenuButton asChild tooltip={app('title')} className="font-semibold">
          <Link href={APP_HOME}>
            <Boxes aria-hidden="true" className="text-primary" />
            <span>{app('title')}</span>
          </Link>
        </SidebarMenuButton>
        {tenant !== undefined && (
          <div className="flex flex-col gap-2">
            <SidebarMenuButton
              asChild
              size="lg"
              tooltip={tenant.name}
              className="rail:h-9 [&>span:first-child]:shrink-0"
            >
              <Link href={tenantHref(tenant.slug)}>
                <Avatar square aria-hidden="true">
                  <AvatarFallback>{initialsOf(tenant.name)}</AvatarFallback>
                </Avatar>
                <span className="font-medium" data-testid="workspace-name">
                  {tenant.name}
                </span>
              </Link>
            </SidebarMenuButton>
            {tenants.length > 1 && (
              <div className="px-2 rail:hidden">
                <TenantSwitcher
                  tenants={tenants}
                  current={tenant.slug}
                  label={t('switcher')}
                  basePath="/t"
                />
              </div>
            )}
          </div>
        )}
      </SidebarHeader>
      {tenant === undefined ? (
        links
      ) : (
        <TenantPermissions
          tenantSlug={tenant.slug}
          {...(permissions === undefined ? {} : { initial: permissions })}
        >
          {links}
        </TenantPermissions>
      )}
      {signedIn && (
        <SidebarFooter>
          {tenant !== undefined && <UpgradeLink tenantSlug={tenant.slug} />}
          <form method="post" action="/auth/logout">
            <SidebarMenuButton type="submit" tooltip={t('signOut')}>
              <LogOut aria-hidden="true" />
              <span>{t('signOut')}</span>
            </SidebarMenuButton>
          </form>
        </SidebarFooter>
      )}
    </>
  );
}
