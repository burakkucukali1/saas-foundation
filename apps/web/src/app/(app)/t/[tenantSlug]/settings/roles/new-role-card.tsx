'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@workspace/ui';
import { apiPath } from '@workspace/web-core';
import { useTranslations } from 'next-intl';
import { useId, useState, type ReactNode, type SyntheticEvent } from 'react';
import { failureReason } from '../../../../../../lib/failure.ts';
import { canSubmit } from '../../../../../../lib/role-form.ts';
import { roleSchema, rolesQueryKey, type NewRole } from '../../../../../../lib/tenant-schemas.ts';
import { useToasts } from '../../../../../_shell/use-toasts.ts';
import { bff } from '../../bff.ts';
import { RoleFields } from './role-fields.tsx';
import { useRoles } from './use-roles.ts';

/**
 * Makes a role. The form offers every permission of the catalog, and the access service refuses one
 * the user does not hold (no escalation). Nothing until the catalog is there: the roles card beside
 * it says why.
 */
export function NewRoleCard({ tenantSlug }: { readonly tenantSlug: string }): ReactNode {
  const t = useTranslations('tenant.roles.create');
  const reasons = useTranslations('errors.reasons');
  const toasts = useToasts();
  const queryClient = useQueryClient();
  const roles = useRoles(tenantSlug);
  const titleId = useId();
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);

  const create = useMutation({
    mutationFn: (role: NewRole) =>
      bff().request('POST', apiPath`/api/tenants/${tenantSlug}/roles`, {
        body: role,
        schema: roleSchema,
      }),
    onSuccess: async () => {
      toasts.success(t('created'));
      setName('');
      setChosen([]);
      await queryClient.invalidateQueries({ queryKey: rolesQueryKey(tenantSlug) });
    },
    onError: (error) => {
      // A taken name is said at the field.
      if (failureReason(error) === 'nameTaken') return;
      toasts.failure(error, t('failed'), { denied: t('denied') });
    },
  });
  const taken = create.isError && failureReason(create.error) === 'nameTaken';

  function submit(event: SyntheticEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!canSubmit(name, chosen)) return;
    create.mutate({ name, permissions: chosen });
  }

  if (roles.data === undefined) return null;
  return (
    <Card id="new-role">
      <CardHeader>
        <CardTitle id={titleId}>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-col gap-4"
          onSubmit={submit}
          noValidate
          aria-labelledby={titleId}
        >
          <RoleFields
            name={name}
            onName={(next) => {
              if (create.isError) create.reset();
              setName(next);
            }}
            nameProblem={taken ? reasons('nameTaken') : undefined}
            permissions={roles.data.permissions}
            chosen={chosen}
            onChosen={setChosen}
          />
          <div>
            <Button type="submit" disabled={create.isPending || !canSubmit(name, chosen)}>
              {create.isPending ? t('submitting') : t('submit')}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
