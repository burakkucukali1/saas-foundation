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
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@workspace/ui';
import { apiPath } from '@workspace/web-core';
import { MailIcon } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { roleLabel } from '../../../../lib/member-form.ts';
import {
  invitationsQueryKey,
  invitationsSchema,
  type Invitation,
  type Roles,
} from '../../../../lib/tenant-schemas.ts';
import { useToasts } from '../../../_shell/use-toasts.ts';
import { bff } from './bff.ts';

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
        <Badge
          variant={invitation.role === undefined ? 'outline' : 'secondary'}
          className="max-w-full shrink whitespace-normal wrap-anywhere"
        >
          {invitation.role === undefined ? t('noRole') : roleLabel(invitation.role, roles)}
        </Badge>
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
          <p role="status" className="text-muted-foreground">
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
