'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
} from '@workspace/ui';
import { apiPath } from '@workspace/web-core';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { roleName } from '../../../../../../lib/role-name.ts';
import { rolesQueryKey, type Role } from '../../../../../../lib/tenant-schemas.ts';
import { useToasts } from '../../../../../_shell/use-toasts.ts';
import { bff } from '../../bff.ts';

/** The button that deletes a role, and the question before it does. */
export function DeleteRole({
  tenantSlug,
  role,
}: {
  readonly tenantSlug: string;
  readonly role: Role;
}): ReactNode {
  const t = useTranslations('tenant.roles.delete');
  const toasts = useToasts();
  const queryClient = useQueryClient();
  const name = roleName(role, useLocale());
  const remove = useMutation({
    mutationFn: () => bff().request('DELETE', apiPath`/api/tenants/${tenantSlug}/roles/${role.id}`),
    onSuccess: () => {
      toasts.success(t('done', { name }));
    },
    onError: (error) => {
      toasts.failure(error, t('failed'), { denied: t('denied'), conflict: t('conflict') });
    },
    // Also after a refusal: a role changed meanwhile (409) is shown as it is now.
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: rolesQueryKey(tenantSlug) });
    },
  });
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          disabled={remove.isPending}
          aria-label={t('label', { name })}
        >
          {t('submit')}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">
            {t('confirm.title', { name })}
          </AlertDialogTitle>
          <AlertDialogDescription>{t('confirm.description')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('confirm.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              remove.mutate();
            }}
          >
            {t('confirm.submit')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
