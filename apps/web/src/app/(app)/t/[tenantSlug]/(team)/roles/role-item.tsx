'use client';

import { Button } from '@workspace/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { roleName } from '../../../../../../lib/role-name.ts';
import type { Role, Roles } from '../../../../../../lib/tenant-schemas.ts';
import { useMay } from '../../../../../_shell/permissions.tsx';
import { RoleBadge } from '../../role-badge.tsx';
import { DeleteRole } from './delete-role.tsx';
import { EditRole } from './edit-role.tsx';
import { PermissionList } from './permission-list.tsx';

/**
 * One of the workspace's own roles: with its controls for who may manage the roles, and for everyone
 * else as it is, with what it allows (the reader's view).
 */
export function RoleItem({
  tenantSlug,
  role,
  roles,
}: {
  readonly tenantSlug: string;
  readonly role: Role;
  /** The roles around it, and the catalog: what its form needs. */
  readonly roles: Roles;
}): ReactNode {
  const t = useTranslations('tenant.roles');
  const name = roleName(role, useLocale());
  const mayManage = useMay()('access.roles.manage');
  const [editing, setEditing] = useState(false);
  return (
    <li className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <RoleBadge kind="tenant">{name}</RoleBadge>
        <span className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground">
            {t('permissionCount', { count: role.permissions.length })}
          </span>
          {mayManage && (
            <>
              <Button
                variant="outline"
                size="sm"
                aria-label={t('edit.label', { name })}
                aria-expanded={editing}
                onClick={() => {
                  setEditing(!editing);
                }}
              >
                {t('edit.submit')}
              </Button>
              <DeleteRole tenantSlug={tenantSlug} role={role} />
            </>
          )}
        </span>
      </div>
      {!mayManage && (
        <PermissionList permissions={role.permissions} label={t('permissionsOf', { name })} />
      )}
      {mayManage && editing && (
        <EditRole
          tenantSlug={tenantSlug}
          role={role}
          roles={roles}
          onSaved={() => {
            setEditing(false);
          }}
          onCancel={() => {
            setEditing(false);
          }}
        />
      )}
    </li>
  );
}
