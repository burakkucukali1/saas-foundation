'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@workspace/ui';
import { apiPath } from '@workspace/web-core';
import { useTranslations } from 'next-intl';
import { useId, useState, type ReactNode, type SyntheticEvent } from 'react';
import { failureReason } from '../../../../../../lib/failure.ts';
import { canSubmit, editable } from '../../../../../../lib/role-form.ts';
import {
  roleSchema,
  rolesQueryKey,
  type NewRole,
  type Role,
} from '../../../../../../lib/tenant-schemas.ts';
import { useToasts } from '../../../../../_shell/use-toasts.ts';
import { bff } from '../../bff.ts';
import { RoleFields } from './role-fields.tsx';

/** Changes a role as a whole: its name and its permissions. */
export function EditRole({
  tenantSlug,
  role,
  permissions,
  onSaved,
  onCancel,
}: {
  readonly tenantSlug: string;
  readonly role: Role;
  readonly permissions: readonly string[];
  readonly onSaved: () => void;
  readonly onCancel: () => void;
}): ReactNode {
  const t = useTranslations('tenant.roles.edit');
  const reasons = useTranslations('errors.reasons');
  const toasts = useToasts();
  const queryClient = useQueryClient();
  const titleId = useId();
  const [name, setName] = useState(role.name);
  const [chosen, setChosen] = useState(() => editable(permissions, role.permissions));

  const update = useMutation({
    mutationFn: (edited: NewRole) =>
      bff().request('PUT', apiPath`/api/tenants/${tenantSlug}/roles/${role.id}`, {
        body: edited,
        schema: roleSchema,
      }),
    onSuccess: async () => {
      toasts.success(t('saved'));
      await queryClient.invalidateQueries({ queryKey: rolesQueryKey(tenantSlug) });
      onSaved();
    },
    onError: (error) => {
      if (failureReason(error) === 'nameTaken') return;
      toasts.failure(error, t('failed'), { denied: t('denied') });
    },
  });
  const taken = update.isError && failureReason(update.error) === 'nameTaken';

  function submit(event: SyntheticEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!canSubmit(name, chosen)) return;
    update.mutate({ name, permissions: chosen });
  }

  return (
    <form
      className="flex flex-col gap-4 rounded-md border p-4"
      onSubmit={submit}
      noValidate
      aria-labelledby={titleId}
    >
      <h4 id={titleId} className="text-sm font-medium">
        {t('title', { name: role.name })}
      </h4>
      <RoleFields
        name={name}
        onName={(next) => {
          if (update.isError) update.reset();
          setName(next);
        }}
        nameProblem={taken ? reasons('nameTaken') : undefined}
        permissions={permissions}
        chosen={chosen}
        onChosen={setChosen}
      />
      <div className="flex gap-2">
        <Button type="submit" disabled={update.isPending || !canSubmit(name, chosen)}>
          {update.isPending ? t('saving') : t('save')}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}
