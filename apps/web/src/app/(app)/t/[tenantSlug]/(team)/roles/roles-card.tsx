'use client';

import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@workspace/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useId, type ReactNode } from 'react';
import { byName, roleName } from '../../../../../../lib/role-name.ts';
import { RoleBadge } from '../../role-badge.tsx';
import { RoleItem } from './role-item.tsx';
import { useRoles } from './use-roles.ts';

/** The roles there are: those every workspace has, and this one's own. Every member may read them. */
export function RolesCard({ tenantSlug }: { readonly tenantSlug: string }): ReactNode {
  const t = useTranslations('tenant.roles');
  const locale = useLocale();
  const id = useId();
  const roles = useRoles(tenantSlug);
  return (
    <Card id="roles">
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {roles.isPending && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('loading')}
          </p>
        )}
        {roles.isError && <Alert variant="destructive">{t('loadFailed')}</Alert>}
        {roles.data !== undefined && (
          <>
            <section className="flex flex-col gap-2" aria-labelledby={`${id}-system`}>
              <h3 id={`${id}-system`} className="text-sm font-medium">
                {t('system')}
              </h3>
              <ul className="flex flex-wrap gap-2">
                {roles.data.systemRoles.map((role) => (
                  <li key={role.key}>
                    <RoleBadge kind="system">{roleName(role, locale)}</RoleBadge>
                  </li>
                ))}
              </ul>
            </section>
            <section className="flex flex-col gap-2" aria-labelledby={`${id}-own`}>
              <h3 id={`${id}-own`} className="text-sm font-medium">
                {t('own')}
              </h3>
              {roles.data.items.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('none')}</p>
              ) : (
                <ul className="flex flex-col gap-4" data-testid="tenant-roles">
                  {byName(roles.data.items, locale).map((role) => (
                    <RoleItem
                      key={role.id}
                      tenantSlug={tenantSlug}
                      role={role}
                      roles={roles.data}
                    />
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </CardContent>
    </Card>
  );
}
