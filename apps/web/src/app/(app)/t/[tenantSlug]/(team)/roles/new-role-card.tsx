'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@workspace/ui';
import { apiPath } from '@workspace/web-core';
import { useTranslations } from 'next-intl';
import { useId, useState, type ReactNode } from 'react';
import { roleSchema, rolesQueryKey, type NewRole } from '../../../../../../lib/tenant-schemas.ts';
import { useToasts } from '../../../../../_shell/use-toasts.ts';
import { bff } from '../../bff.ts';
import { RoleForm } from './role-form.tsx';
import { useRoles } from './use-roles.ts';

/**
 * Makes a role. The form offers every permission of the catalog, and the access service refuses one
 * the user does not hold (no escalation). Nothing until the catalog is there: the roles card beside
 * it says why.
 */
export function NewRoleCard({ tenantSlug }: { readonly tenantSlug: string }): ReactNode {
  const t = useTranslations('tenant.roles.create');
  const toasts = useToasts();
  const queryClient = useQueryClient();
  const roles = useRoles(tenantSlug);
  const titleId = useId();
  // A role that was made leaves an empty form: a new one, by its key.
  const [made, setMade] = useState(0);

  const create = useMutation({
    mutationFn: (role: NewRole) =>
      bff().request('POST', apiPath`/api/tenants/${tenantSlug}/roles`, {
        body: role,
        schema: roleSchema,
      }),
    onSuccess: () => {
      toasts.success(t('created'));
      setMade((count) => count + 1);
    },
    onError: (error) => {
      toasts.failure(error, t('failed'), { denied: t('denied') });
    },
    // Also after a refusal: with the roles as they are now, the form says which name is taken.
    onSettled: () => queryClient.invalidateQueries({ queryKey: rolesQueryKey(tenantSlug) }),
  });

  if (roles.data === undefined) return null;
  return (
    <Card id="new-role">
      <CardHeader>
        <CardTitle id={titleId}>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent>
        <RoleForm
          key={made}
          className="flex flex-col gap-4"
          labelledBy={titleId}
          roles={roles.data}
          onRole={(role) => {
            if (!create.isPending) create.mutate(role);
          }}
        >
          <div>
            <Button type="submit" disabled={create.isPending}>
              {create.isPending ? t('submitting') : t('submit')}
            </Button>
          </div>
        </RoleForm>
      </CardContent>
    </Card>
  );
}
