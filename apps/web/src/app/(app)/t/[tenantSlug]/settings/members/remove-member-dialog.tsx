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
} from '@workspace/ui';
import { apiPath } from '@workspace/web-core';
import { Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { memberLabel } from '../../../../../../lib/member-form.ts';
import { membersQueryKey, type Member } from '../../../../../../lib/tenant-schemas.ts';
import { IconButton } from '../../../../../_shell/icon-button.tsx';
import { useToasts } from '../../../../../_shell/use-toasts.ts';
import { bff } from '../../bff.ts';

/** The bin of a member's row, and the question before it removes them. */
export function RemoveMemberDialog({
  tenantSlug,
  member,
}: {
  readonly tenantSlug: string;
  readonly member: Member;
}): ReactNode {
  const t = useTranslations('tenant.members');
  const toasts = useToasts();
  const queryClient = useQueryClient();
  const label = memberLabel(member);
  const remove = useMutation({
    mutationFn: () =>
      bff().request('DELETE', apiPath`/api/tenants/${tenantSlug}/members/${member.subject}`),
    onSuccess: () => {
      toasts.success(t('remove.done'));
    },
    onError: (error) => {
      toasts.failure(error, t('remove.failed'), { denied: t('remove.denied') });
    },
    // Also after a refusal: a step before the refused one may have changed the roles.
    onSettled: () => queryClient.invalidateQueries({ queryKey: membersQueryKey(tenantSlug) }),
  });

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <IconButton
          tooltip={t('remove.submit')}
          aria-label={t('remove.label', { member: label })}
          disabled={remove.isPending}
        >
          <Trash2 aria-hidden="true" />
        </IconButton>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">
            {t('remove.confirm.title', { member: label })}
          </AlertDialogTitle>
          <AlertDialogDescription>{t('remove.confirm.description')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('remove.confirm.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              remove.mutate();
            }}
          >
            {t('remove.confirm.submit')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
