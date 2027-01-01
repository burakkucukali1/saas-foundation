'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@workspace/ui';
import { apiPath } from '@workspace/web-core';
import { useLocale, useTranslations } from 'next-intl';
import { useId, type ReactNode } from 'react';
import { roleName } from '../../../../../../lib/role-name.ts';
import {
  roleSchema,
  rolesQueryKey,
  type NewRole,
  type Role,
  type Roles,
} from '../../../../../../lib/tenant-schemas.ts';
import { useToasts } from '../../../../../_shell/use-toasts.ts';
import { bff } from '../../bff.ts';
import { RoleForm } from './role-form.tsx';

/** Changes a role as a whole: its names and its permissions. */
export function EditRole({
  tenantSlug,
  role,
  roles,
  onSaved,
  onCancel,
}: {
  readonly tenantSlug: string;
  readonly role: Role;
  readonly roles: Roles;
  readonly onSaved: () => void;
  readonly onCancel: () => void;
}): ReactNode {
  const t = useTranslations('tenant.roles.edit');
  const toasts = useToasts();
  const queryClient = useQueryClient();
  const name = roleName(role, useLocale());
  const titleId = useId();
  const update = useMutation({
    mutationFn: (edited: NewRole) =>
      bff().request('PUT', apiPath`/api/tenants/${tenantSlug}/roles/${role.id}`, {
        body: edited,
        schema: roleSchema,
      }),
    onSuccess: () => {
      toasts.success(t('saved'));
      onSaved();
    },
    onError: (error) => {
      toasts.failure(error, t('failed'), { denied: t('denied') });
    },
    // Also after a refusal: with the roles as they are now, the form says which name is taken.
    onSettled: () => queryClient.invalidateQueries({ queryKey: rolesQueryKey(tenantSlug) }),
  });

  return (
    <RoleForm
      className="flex flex-col gap-4 rounded-md border p-4"
      labelledBy={titleId}
      roles={roles}
      role={role}
      onRole={(edited) => {
        if (!update.isPending) update.mutate(edited);
      }}
    >
      <h4 id={titleId} className="order-first text-sm font-medium">
        {t('title', { name })}
      </h4>
      <div className="flex gap-2">
        <Button type="submit" disabled={update.isPending}>
          {update.isPending ? t('saving') : t('save')}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('cancel')}
        </Button>
      </div>
    </RoleForm>
  );
}
