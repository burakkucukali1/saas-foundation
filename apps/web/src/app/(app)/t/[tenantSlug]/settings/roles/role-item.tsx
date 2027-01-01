'use client';

import { Button } from '@workspace/ui';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import type { Role } from '../../../../../../lib/tenant-schemas.ts';
import { useMay } from '../../../../../_shell/permissions.tsx';
import { RoleBadge } from '../../role-badge.tsx';
import { DeleteRole } from './delete-role.tsx';
import { EditRole } from './edit-role.tsx';

/**
 * One of the workspace's own roles: with its controls for who may manage the roles, and for everyone
 * else as it is, with what it allows (the reader's view).
 */
export function RoleItem({
  tenantSlug,
  role,
  permissions,
}: {
  readonly tenantSlug: string;
  readonly role: Role;
  /** The catalog: what a role may allow. */
  readonly permissions: readonly string[];
}): ReactNode {
  const t = useTranslations('tenant.roles');
  const mayManage = useMay()('access.roles.manage');
  const [editing, setEditing] = useState(false);
  return (
    <li className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <RoleBadge kind="tenant">{role.name}</RoleBadge>
        <span className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground">
            {t('permissionCount', { count: role.permissions.length })}
          </span>
          {mayManage && (
            <>
              <Button
                variant="outline"
                size="sm"
                aria-label={t('edit.label', { name: role.name })}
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
        <ul
          className="flex flex-col gap-1 text-sm text-muted-foreground"
          aria-label={t('permissionsOf', { name: role.name })}
        >
          {role.permissions.map((key) => (
            <li key={key}>
              <code className="wrap-anywhere">{key}</code>
            </li>
          ))}
        </ul>
      )}
      {mayManage && editing && (
        <EditRole
          tenantSlug={tenantSlug}
          role={role}
          permissions={permissions}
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
