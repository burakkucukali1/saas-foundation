'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Label,
  NativeSelect,
  NativeSelectOption,
} from '@workspace/ui';
import { apiPath, createApiClient } from '@workspace/web-core';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { useId, useState, type ReactNode, type SyntheticEvent } from 'react';
import { failureReason } from '../../../../lib/failure.ts';
import {
  roleChoices,
  roleFromValue,
  roleLabel,
  roleValue,
  type RoleChoice,
} from '../../../../lib/member-form.ts';
import { emailLocaleOf } from '../../../../lib/notification.ts';
import {
  invitationsQueryKey,
  invitationsSchema,
  membersQueryKey,
  membersSchema,
  newInvitationSchema,
  rolesQueryKey,
  rolesSchema,
  type Invitation,
  type Member,
  type Roles,
} from '../../../../lib/tenant-schemas.ts';
import { useToasts } from '../../../_shell/use-toasts.ts';

// The members of one tenant, read, invited, given another role and removed through the
// backend-for-frontend (/api/tenants/...), which adds the user's token on the server. The tenancy
// service keeps the memberships and the invitations (docs/adr/0024, 0035), the access service the
// roles: each decides what the user may do, and the access service keeps its rules (no escalation,
// the last owner stays). An invited user joins without a role; a member gives one here.

function bff(timeoutMs?: number): ReturnType<typeof createApiClient> {
  return createApiClient({
    baseUrl: window.location.origin,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}

/** Longer than the server's own wait for the invitation's email (server/tenant-data.ts). */
const INVITE_TIMEOUT_MS = 60_000;

function MemberRow({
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
  const current = member.roles[0];
  const [chosen, setChosen] = useState(current === undefined ? '' : roleValue(current));

  const change = useMutation({
    mutationFn: (value: string) =>
      bff().request('PUT', apiPath`/api/tenants/${tenantSlug}/members/${member.subject}`, {
        body: { role: roleFromValue(value) },
      }),
    onSuccess: () => {
      toasts.success(t('change.done'));
    },
    onError: (error) => {
      toasts.failure(error, t('change.failed'), { denied: t('change.denied') });
    },
    // Also after a refusal: a step before the refused one may have changed the roles.
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: membersQueryKey(tenantSlug) });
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
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: membersQueryKey(tenantSlug) });
    },
  });

  return (
    <li className="flex flex-col gap-2" data-testid="tenant-member">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex flex-wrap items-center gap-2">
          <code className="text-sm wrap-anywhere">{member.subject}</code>
          {isYou && <Badge variant="secondary">{t('you')}</Badge>}
          <span className="text-sm text-muted-foreground">
            {member.roles.length === 0
              ? t('noRole')
              : member.roles.map((role) => roleLabel(role, roles)).join(', ')}
          </span>
        </span>
        <span className="flex flex-wrap items-center gap-2">
          <Label htmlFor={roleId} className="sr-only">
            {t('roleOf', { subject: member.subject })}
          </Label>
          <NativeSelect
            id={roleId}
            size="sm"
            value={chosen}
            onChange={(event) => {
              setChosen(event.target.value);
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
            disabled={change.isPending || chosen === '' || roleFromValue(chosen) === undefined}
            aria-label={t('change.label', { subject: member.subject })}
            onClick={() => {
              change.mutate(chosen);
            }}
          >
            {t('change.submit')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={remove.isPending}
            aria-label={t('remove.label', { subject: member.subject })}
            onClick={() => {
              remove.mutate();
            }}
          >
            {t('remove.submit')}
          </Button>
        </span>
      </div>
    </li>
  );
}

function InvitationRow({
  tenantSlug,
  invitation,
}: {
  readonly tenantSlug: string;
  readonly invitation: Invitation;
}): ReactNode {
  const t = useTranslations('tenant.members.invitations');
  const toasts = useToasts();
  const format = useFormatter();
  const queryClient = useQueryClient();
  const withdraw = useMutation({
    mutationFn: () =>
      bff().request('DELETE', apiPath`/api/tenants/${tenantSlug}/invitations/${invitation.id}`),
    onSuccess: () => {
      toasts.success(t('withdraw.done'));
    },
    onError: (error) => {
      toasts.failure(error, t('withdraw.failed'), { denied: t('withdraw.denied') });
    },
    // Also after a refusal: an invitation used or withdrawn meanwhile leaves the list.
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: invitationsQueryKey(tenantSlug) });
    },
  });
  return (
    <li className="flex flex-col gap-2" data-testid="tenant-invitation">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-sm">{invitation.email}</span>
          <span className="text-sm text-muted-foreground">
            {t('until', {
              date: format.dateTime(new Date(invitation.expiresAt), {
                year: 'numeric',
                month: 'short',
                day: 'numeric',
              }),
            })}
          </span>
        </span>
        <Button
          variant="outline"
          size="sm"
          disabled={withdraw.isPending}
          aria-label={t('withdraw.label', { email: invitation.email })}
          onClick={() => {
            withdraw.mutate();
          }}
        >
          {t('withdraw.submit')}
        </Button>
      </div>
    </li>
  );
}

/** The open invitations: each holds a seat of the plan's member limit until it is used. */
function Invitations({ tenantSlug }: { readonly tenantSlug: string }): ReactNode {
  const t = useTranslations('tenant.members.invitations');
  const titleId = useId();
  const invitations = useQuery({
    queryKey: invitationsQueryKey(tenantSlug),
    queryFn: () => bff().get(apiPath`/api/tenants/${tenantSlug}/invitations`, invitationsSchema),
  });
  return (
    <section className="flex flex-col gap-3" aria-labelledby={titleId}>
      <h3 id={titleId} className="text-sm font-medium">
        {t('title')}
      </h3>
      {invitations.isError && <Alert variant="destructive">{t('loadFailed')}</Alert>}
      {invitations.data?.items.length === 0 && (
        <p className="text-sm text-muted-foreground">{t('empty')}</p>
      )}
      {invitations.data !== undefined && invitations.data.items.length > 0 && (
        <ul className="flex flex-col gap-3" data-testid="tenant-invitations">
          {invitations.data.items.map((invitation) => (
            <InvitationRow key={invitation.id} tenantSlug={tenantSlug} invitation={invitation} />
          ))}
        </ul>
      )}
    </section>
  );
}

function InviteMember({ tenantSlug }: { readonly tenantSlug: string }): ReactNode {
  const t = useTranslations('tenant.members.invite');
  const reasons = useTranslations('errors.reasons');
  const toasts = useToasts();
  const queryClient = useQueryClient();
  // The email is in the inviter's language: the one they use the app in.
  const locale = emailLocaleOf(useLocale());
  const titleId = useId();
  const emailId = useId();
  const hintId = useId();
  const problemId = useId();
  const [email, setEmail] = useState('');

  const invite = useMutation({
    mutationFn: () =>
      bff(INVITE_TIMEOUT_MS).request('POST', apiPath`/api/tenants/${tenantSlug}/invitations`, {
        body: { email: email.trim(), locale },
      }),
    onSuccess: async () => {
      toasts.success(t('sent'));
      setEmail('');
      await queryClient.invalidateQueries({ queryKey: invitationsQueryKey(tenantSlug) });
    },
    onError: (error) => {
      // An address that is invited already is said at the field.
      if (failureReason(error) === 'alreadyInvited') return;
      toasts.failure(error, t('failed'), { denied: t('denied'), planLimit: t('planLimit') });
    },
  });
  const invited = invite.isError && failureReason(invite.error) === 'alreadyInvited';
  const ready = newInvitationSchema.safeParse({ email: email.trim(), locale }).success;

  function submit(event: SyntheticEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (ready) invite.mutate();
  }

  return (
    <form className="flex flex-col gap-3" onSubmit={submit} noValidate aria-labelledby={titleId}>
      <h3 id={titleId} className="text-sm font-medium">
        {t('title')}
      </h3>
      <div className="flex flex-col gap-1">
        <Label htmlFor={emailId}>{t('email')}</Label>
        <Input
          id={emailId}
          name="email"
          type="email"
          value={email}
          required
          maxLength={254}
          autoComplete="off"
          spellCheck={false}
          aria-describedby={invited ? `${hintId} ${problemId}` : hintId}
          aria-invalid={invited}
          onChange={(event) => {
            if (invite.isError) invite.reset();
            setEmail(event.target.value);
          }}
        />
        <p id={hintId} className="text-sm text-muted-foreground">
          {t('emailHint')}
        </p>
        {invited && (
          <p id={problemId} role="alert" className="text-sm text-destructive">
            {reasons('alreadyInvited')}
          </p>
        )}
      </div>
      <div>
        <Button type="submit" disabled={invite.isPending || !ready}>
          {invite.isPending ? t('submitting') : t('submit')}
        </Button>
      </div>
    </form>
  );
}

export function MembersPanel({
  tenantSlug,
  you,
}: {
  readonly tenantSlug: string;
  /** The signed-in user's id, to mark their own row. */
  readonly you: string;
}): ReactNode {
  const t = useTranslations('tenant.members');
  const members = useQuery({
    queryKey: membersQueryKey(tenantSlug),
    queryFn: () => bff().get(apiPath`/api/tenants/${tenantSlug}/members`, membersSchema),
  });
  // The same query as the roles panel's: the role names and the roles that can be given.
  const roles = useQuery({
    queryKey: rolesQueryKey(tenantSlug),
    queryFn: () => bff().get(apiPath`/api/tenants/${tenantSlug}/roles`, rolesSchema),
  });
  const choices = roles.data === undefined ? [] : roleChoices(roles.data);

  return (
    <Card id="members">
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {members.isPending && <p className="text-muted-foreground">{t('loading')}</p>}
        {members.isError && <Alert variant="destructive">{t('loadFailed')}</Alert>}
        {members.data !== undefined && (
          <ul className="flex flex-col gap-3" data-testid="tenant-members">
            {members.data.items.map((member) => (
              <MemberRow
                key={member.subject}
                tenantSlug={tenantSlug}
                member={member}
                roles={roles.data}
                choices={choices}
                isYou={member.subject === you}
              />
            ))}
          </ul>
        )}
        <Invitations tenantSlug={tenantSlug} />
        <InviteMember tenantSlug={tenantSlug} />
      </CardContent>
    </Card>
  );
}
