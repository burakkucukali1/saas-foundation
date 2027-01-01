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
  Input,
  Label,
  NativeSelect,
  NativeSelectOption,
} from '@workspace/ui';
import { apiPath } from '@workspace/web-core';
import { UserPlusIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useId, useState, type ReactNode, type SyntheticEvent } from 'react';
import { failureReason } from '../../../../../../lib/failure.ts';
import { roleFromValue, type RoleChoice } from '../../../../../../lib/member-form.ts';
import { emailLocaleOf } from '../../../../../../lib/notification.ts';
import { invitationsQueryKey, newInvitationSchema } from '../../../../../../lib/tenant-schemas.ts';
import { Can } from '../../../../../_shell/permissions.tsx';
import { useToasts } from '../../../../../_shell/use-toasts.ts';
import { bff } from '../../bff.ts';
import { INVITE_TIMEOUT_MS } from './invite-timeout.ts';

/** A refusal the user mends in one of the fields, so it is said there and not in a toast. */
function fieldProblem(error: unknown): {
  email?: 'alreadyInvited';
  role?: 'roleDenied' | 'roleGone';
} {
  const reason = failureReason(error);
  if (reason === 'alreadyInvited') return { email: reason };
  if (reason === 'roleDenied' || reason === 'roleGone') return { role: reason };
  return {};
}

/**
 * The button and the dialog that invite someone by email, with the role they get when they accept
 * (docs/adr/0035, 0052). What was typed stays while the dialog is closed, until it was sent.
 */
export function InviteDialog({
  tenantSlug,
  choices,
  roles,
}: {
  readonly tenantSlug: string;
  readonly choices: readonly RoleChoice[];
  /** Whether the choices are there: without them the invitation can offer no role. */
  readonly roles: 'pending' | 'error' | 'success';
}): ReactNode {
  const t = useTranslations('tenant.members.invite');
  const reasons = useTranslations('errors.reasons');
  const toasts = useToasts();
  const queryClient = useQueryClient();
  // The email is in the inviter's language: the one they use the app in.
  const locale = emailLocaleOf(useLocale());
  const id = useId();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('');

  const chosen = roleFromValue(role);
  const invitation = {
    email: email.trim(),
    locale,
    ...(chosen === undefined ? {} : { role: chosen }),
  };
  const invite = useMutation({
    mutationFn: () =>
      bff(INVITE_TIMEOUT_MS).request('POST', apiPath`/api/tenants/${tenantSlug}/invitations`, {
        body: invitation,
      }),
    onSuccess: async () => {
      toasts.success(t('sent'));
      setOpen(false);
      setEmail('');
      setRole('');
      await queryClient.invalidateQueries({ queryKey: invitationsQueryKey(tenantSlug) });
    },
    onError: (error) => {
      const { email: atEmail, role: atRole } = fieldProblem(error);
      if (atEmail !== undefined || atRole !== undefined) return;
      toasts.failure(error, t('failed'), { denied: t('denied'), planLimit: t('planLimit') });
    },
  });
  const problem = invite.isError ? fieldProblem(invite.error) : {};
  const ready = newInvitationSchema.safeParse(invitation).success;

  function submit(event: SyntheticEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (ready && !invite.isPending) invite.mutate();
  }
  /** A changed field is a new try: what was wrong with the last one no longer holds. */
  function edited(): void {
    if (invite.isError) invite.reset();
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <UserPlusIcon aria-hidden="true" />
          {t('open')}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={t('close')}>
        <form className="grid gap-4" onSubmit={submit} noValidate aria-labelledby={`${id}-title`}>
          <DialogHeader>
            <DialogTitle id={`${id}-title`}>{t('title')}</DialogTitle>
            <DialogDescription>{t('description')}</DialogDescription>
          </DialogHeader>
          <Field>
            <Label htmlFor={`${id}-email`}>{t('email')}</Label>
            <Input
              id={`${id}-email`}
              name="email"
              type="email"
              value={email}
              required
              maxLength={254}
              autoComplete="off"
              spellCheck={false}
              aria-describedby={problem.email === undefined ? undefined : `${id}-email-problem`}
              aria-invalid={problem.email !== undefined}
              onChange={(event) => {
                edited();
                setEmail(event.target.value);
              }}
            />
            {problem.email !== undefined && (
              <FieldError id={`${id}-email-problem`}>{reasons(problem.email)}</FieldError>
            )}
          </Field>
          {/* Who may not give a role invites without one. */}
          <Can all={['access.assignments.manage']}>
            <Field>
              <Label htmlFor={`${id}-role`}>{t('role')}</Label>
              <NativeSelect
                id={`${id}-role`}
                name="role"
                value={role}
                disabled={roles === 'pending'}
                aria-describedby={
                  problem.role === undefined
                    ? `${id}-role-hint`
                    : `${id}-role-hint ${id}-role-problem`
                }
                aria-invalid={problem.role !== undefined}
                onChange={(event) => {
                  edited();
                  setRole(event.target.value);
                }}
              >
                <NativeSelectOption value="">{t('noRole')}</NativeSelectOption>
                {choices.map((choice) => (
                  <NativeSelectOption key={choice.value} value={choice.value}>
                    {choice.label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <FieldDescription id={`${id}-role-hint`}>
                {roles === 'error' ? t('rolesFailed') : t('roleHint')}
              </FieldDescription>
              {problem.role !== undefined && (
                <FieldError id={`${id}-role-problem`}>{reasons(problem.role)}</FieldError>
              )}
            </Field>
          </Can>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">{t('cancel')}</Button>
            </DialogClose>
            <Button type="submit" disabled={invite.isPending || !ready}>
              {invite.isPending ? t('submitting') : t('submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
