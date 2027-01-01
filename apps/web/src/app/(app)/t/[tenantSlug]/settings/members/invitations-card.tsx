'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@workspace/ui';
import { apiPath } from '@workspace/web-core';
import { MailIcon } from 'lucide-react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { roleLabel } from '../../../../../../lib/member-form.ts';
import { emailLocaleOf } from '../../../../../../lib/notification.ts';
import {
  invitationsQueryKey,
  invitationsSchema,
  type Invitation,
  type Roles,
} from '../../../../../../lib/tenant-schemas.ts';
import { useMay } from '../../../../../_shell/permissions.tsx';
import { useToasts } from '../../../../../_shell/use-toasts.ts';
import { bff } from '../../bff.ts';
import { INVITE_TIMEOUT_MS } from './invite-timeout.ts';
import { RoleBadge } from '../../role-badge.tsx';

function InvitationRow({
  tenantSlug,
  invitation,
  roles,
}: {
  readonly tenantSlug: string;
  readonly invitation: Invitation;
  readonly roles: Roles | undefined;
}): ReactNode {
  const t = useTranslations('tenant.members.invitations');
  const toasts = useToasts();
  const format = useFormatter();
  const queryClient = useQueryClient();
  // The email is in the sender's language: the one they use the app in.
  const locale = emailLocaleOf(useLocale());
  // Also after a refusal: an invitation used or withdrawn meanwhile leaves the list.
  const refresh = (): Promise<void> =>
    queryClient.invalidateQueries({ queryKey: invitationsQueryKey(tenantSlug) });
  const resend = useMutation({
    mutationFn: () =>
      bff(INVITE_TIMEOUT_MS).request(
        'POST',
        apiPath`/api/tenants/${tenantSlug}/invitations/${invitation.id}/resend`,
        { body: { locale } },
      ),
    onSuccess: () => {
      toasts.success(t('resend.done'));
    },
    onError: (error) => {
      toasts.failure(error, t('resend.failed'), { denied: t('resend.denied') });
    },
    onSettled: refresh,
  });
  const withdraw = useMutation({
    mutationFn: () =>
      bff().request('DELETE', apiPath`/api/tenants/${tenantSlug}/invitations/${invitation.id}`),
    onSuccess: () => {
      toasts.success(t('withdraw.done'));
    },
    onError: (error) => {
      toasts.failure(error, t('withdraw.failed'), { denied: t('withdraw.denied') });
    },
    onSettled: refresh,
  });
  // Sending it again gives its role anew: as with a new invitation, only who may give one can.
  const mayResend = useMay()('access.assignments.manage') || invitation.role === undefined;
  const busy = resend.isPending || withdraw.isPending;
  return (
    <li
      className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 md:flex-row md:items-center md:justify-between"
      data-testid="tenant-invitation"
    >
      <div className="flex min-w-0 flex-col text-sm">
        <span className="font-medium wrap-anywhere">{invitation.email}</span>
        <span className="text-xs text-muted-foreground">
          {t('until', {
            date: format.dateTime(new Date(invitation.expiresAt), {
              year: 'numeric',
              month: 'short',
              day: 'numeric',
            }),
          })}
        </span>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <RoleBadge kind={invitation.role?.kind ?? 'none'}>
          {invitation.role === undefined ? t('noRole') : roleLabel(invitation.role, roles, locale)}
        </RoleBadge>
        {mayResend && (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            aria-label={t('resend.label', { email: invitation.email })}
            onClick={() => {
              resend.mutate();
            }}
          >
            {resend.isPending ? t('resend.submitting') : t('resend.submit')}
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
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
export function InvitationsCard({
  tenantSlug,
  roles,
}: {
  readonly tenantSlug: string;
  readonly roles: Roles | undefined;
}): ReactNode {
  const t = useTranslations('tenant.members.invitations');
  const invitations = useQuery({
    queryKey: invitationsQueryKey(tenantSlug),
    queryFn: () => bff().get(apiPath`/api/tenants/${tenantSlug}/invitations`, invitationsSchema),
  });
  return (
    <Card id="invitations">
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent>
        {invitations.isPending && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('loading')}
          </p>
        )}
        {invitations.isError && <Alert variant="destructive">{t('loadFailed')}</Alert>}
        {invitations.data?.items.length === 0 && (
          <Empty>
            <EmptyHeader>
              <EmptyMedia>
                <MailIcon aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>{t('empty.title')}</EmptyTitle>
              <EmptyDescription>{t('empty.description')}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        {invitations.data !== undefined && invitations.data.items.length > 0 && (
          <ul className="flex flex-col divide-y" data-testid="tenant-invitations">
            {invitations.data.items.map((invitation) => (
              <InvitationRow
                key={invitation.id}
                tenantSlug={tenantSlug}
                invitation={invitation}
                roles={roles}
              />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
