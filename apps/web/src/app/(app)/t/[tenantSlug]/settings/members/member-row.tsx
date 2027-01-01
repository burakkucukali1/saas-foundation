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
  Avatar,
  AvatarFallback,
  Button,
  Label,
  NativeSelect,
  NativeSelectOption,
} from '@workspace/ui';
import { apiPath } from '@workspace/web-core';
import { useFormatter, useTranslations } from 'next-intl';
import { useId, useState, type ReactNode } from 'react';
import { initialsOf } from '../../../../../../lib/initials.ts';
import {
  memberLabel,
  roleFromValue,
  roleLabel,
  roleValue,
  type RoleChoice,
} from '../../../../../../lib/member-form.ts';
import { membersQueryKey, type Member, type Roles } from '../../../../../../lib/tenant-schemas.ts';
import { Can } from '../../../../../_shell/permissions.tsx';
import { useToasts } from '../../../../../_shell/use-toasts.ts';
import { bff } from '../../bff.ts';
import { RoleBadge } from '../../role-badge.tsx';

/** Who the member is: a name and an address, or the id while Keycloak gives neither. */
function Identity({
  member,
  isYou,
}: {
  readonly member: Member;
  readonly isYou: boolean;
}): ReactNode {
  const t = useTranslations('tenant.members');
  const format = useFormatter();
  const label = memberLabel(member);
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Avatar aria-hidden="true">
        <AvatarFallback>{initialsOf(label)}</AvatarFallback>
      </Avatar>
      <div className="flex min-w-0 flex-col text-sm">
        <span className="font-medium wrap-anywhere">
          {label}
          {isYou && <span className="font-normal text-muted-foreground"> {t('you')}</span>}
        </span>
        {member.name !== undefined && member.email !== undefined && (
          <span className="wrap-anywhere text-muted-foreground">{member.email}</span>
        )}
        <span className="text-xs text-muted-foreground">
          {t('joined', {
            date: format.dateTime(new Date(member.since), {
              year: 'numeric',
              month: 'short',
              day: 'numeric',
            }),
          })}
        </span>
      </div>
    </div>
  );
}

export function MemberRow({
  tenantSlug,
  member,
  roles,
  choices,
  isYou,
}: {
  readonly tenantSlug: string;
  readonly member: Member;
  readonly roles: Roles | undefined;
  readonly choices: readonly RoleChoice[];
  readonly isYou: boolean;
}): ReactNode {
  const t = useTranslations('tenant.members');
  const toasts = useToasts();
  const queryClient = useQueryClient();
  const roleId = useId();
  const label = memberLabel(member);
  const current = member.roles[0];
  const held = current === undefined ? '' : roleValue(current);
  // What the user picked and has not sent yet; the role held otherwise, also when it changes.
  const [picked, setPicked] = useState<string>();
  const chosen = picked ?? held;
  const refresh = (): Promise<void> =>
    queryClient.invalidateQueries({ queryKey: membersQueryKey(tenantSlug) });

  const change = useMutation({
    mutationFn: (value: string) =>
      bff().request('PUT', apiPath`/api/tenants/${tenantSlug}/members/${member.subject}`, {
        body: { role: roleFromValue(value) },
      }),
    onSuccess: async () => {
      toasts.success(t('change.done'));
      await refresh();
      setPicked(undefined);
    },
    onError: async (error) => {
      toasts.failure(error, t('change.failed'), { denied: t('change.denied') });
      // A step before the refused one may have changed the roles.
      await refresh();
    },
  });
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
    onSettled: refresh,
  });

  return (
    <li
      className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 md:flex-row md:items-center md:justify-between"
      data-testid="tenant-member"
      data-subject={member.subject}
    >
      <Identity member={member} isYou={isYou} />
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="flex min-w-0 flex-wrap gap-1" data-testid="member-roles">
          {member.roles.length === 0 && <RoleBadge kind="none">{t('noRole')}</RoleBadge>}
          {member.roles.map((role) => (
            <RoleBadge key={roleValue(role)} kind={role.kind}>
              {roleLabel(role, roles)}
            </RoleBadge>
          ))}
        </span>
        <Can all={['access.assignments.manage']}>
          <Label htmlFor={roleId} className="sr-only">
            {t('roleOf', { member: label })}
          </Label>
          <NativeSelect
            id={roleId}
            size="sm"
            value={chosen}
            disabled={change.isPending || remove.isPending}
            onChange={(event) => {
              setPicked(event.target.value);
            }}
          >
            {chosen === '' && <NativeSelectOption value="">{t('chooseRole')}</NativeSelectOption>}
            {choices.map((choice) => (
              <NativeSelectOption key={choice.value} value={choice.value}>
                {choice.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <Button
            variant="outline"
            size="sm"
            disabled={change.isPending || remove.isPending || roleFromValue(chosen) === undefined}
            aria-label={t('change.label', { member: label })}
            onClick={() => {
              change.mutate(chosen);
            }}
          >
            {t('change.submit')}
          </Button>
        </Can>
        {/* Removing takes the member's roles away first. */}
        <Can all={['tenancy.members.manage', 'access.assignments.manage']}>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                disabled={remove.isPending}
                aria-label={t('remove.label', { member: label })}
              >
                {t('remove.submit')}
              </Button>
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
        </Can>
      </div>
    </li>
  );
}
