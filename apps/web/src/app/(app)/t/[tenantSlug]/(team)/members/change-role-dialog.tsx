'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Field,
  FieldDescription,
  FieldError,
  Label,
  NativeSelect,
  NativeSelectOption,
} from '@workspace/ui';
import { apiPath } from '@workspace/web-core';
import { Pencil } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useState, type ReactNode } from 'react';
import {
  memberLabel,
  roleFromValue,
  roleValue,
  type RoleChoice,
} from '../../../../../../lib/member-form.ts';
import { membersQueryKey, type Member } from '../../../../../../lib/tenant-schemas.ts';
import { IconButton } from '../../../../../_shell/icon-button.tsx';
import { useToasts } from '../../../../../_shell/use-toasts.ts';
import { bff } from '../../bff.ts';

/** The pencil of a member's row, and the dialog behind it, which gives the member another role. */
export function ChangeRoleDialog({
  tenantSlug,
  member,
  choices,
  roles,
}: {
  readonly tenantSlug: string;
  readonly member: Member;
  readonly choices: readonly RoleChoice[];
  /** Whether the choices are there. */
  readonly roles: 'pending' | 'error' | 'success';
}): ReactNode {
  const t = useTranslations('tenant.members');
  const rolesText = useTranslations('tenant.roles');
  const toasts = useToasts();
  const queryClient = useQueryClient();
  const roleId = useId();
  const label = memberLabel(member);
  const current = member.roles[0];
  const held = current === undefined ? '' : roleValue(current);
  const [open, setOpen] = useState(false);
  // What the user picked and has not sent yet; the role held otherwise.
  const [picked, setPicked] = useState<string>();
  const chosen = picked ?? held;

  const change = useMutation({
    mutationFn: (value: string) =>
      bff().request('PUT', apiPath`/api/tenants/${tenantSlug}/members/${member.subject}`, {
        body: { role: roleFromValue(value) },
      }),
    onSuccess: () => {
      toasts.success(t('change.done'));
      setOpen(false);
      setPicked(undefined);
    },
    onError: (error) => {
      toasts.failure(error, t('change.failed'), { denied: t('change.denied') });
    },
    // Also after a refusal: a step before the refused one may have changed the roles.
    onSettled: () => queryClient.invalidateQueries({ queryKey: membersQueryKey(tenantSlug) }),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setPicked(undefined);
      }}
    >
      <DialogTrigger asChild>
        <IconButton tooltip={t('change.submit')} aria-label={t('change.label', { member: label })}>
          <Pencil aria-hidden="true" />
        </IconButton>
      </DialogTrigger>
      <DialogContent closeLabel={t('change.cancel')}>
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (!change.isPending && picked !== undefined) change.mutate(picked);
          }}
        >
          <DialogHeader>
            <DialogTitle className="wrap-anywhere">
              {t('change.label', { member: label })}
            </DialogTitle>
            <DialogDescription>{t('change.description')}</DialogDescription>
          </DialogHeader>
          <Field>
            <Label htmlFor={roleId}>{t('change.role')}</Label>
            <NativeSelect
              id={roleId}
              value={chosen}
              disabled={change.isPending || roles !== 'success'}
              aria-describedby={roles === 'success' ? undefined : `${roleId}-status`}
              onChange={(event) => {
                setPicked(event.target.value);
              }}
            >
              {held === '' && (
                <NativeSelectOption value="" disabled>
                  {t('chooseRole')}
                </NativeSelectOption>
              )}
              {choices.map((choice) => (
                <NativeSelectOption key={choice.value} value={choice.value}>
                  {choice.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {roles === 'pending' && (
              <FieldDescription id={`${roleId}-status`}>{rolesText('loading')}</FieldDescription>
            )}
            {roles === 'error' && (
              <FieldError id={`${roleId}-status`}>{rolesText('loadFailed')}</FieldError>
            )}
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">{t('change.cancel')}</Button>
            </DialogClose>
            <Button type="submit" disabled={change.isPending || chosen === held}>
              {change.isPending ? t('change.saving') : t('change.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
