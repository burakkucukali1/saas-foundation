'use client';

import { useQuery } from '@tanstack/react-query';
import {
  Alert,
  Badge,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@workspace/ui';
import { apiPath } from '@workspace/web-core';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { roleChoices } from '../../../../lib/member-form.ts';
import {
  membersQueryKey,
  membersSchema,
  rolesQueryKey,
  rolesSchema,
} from '../../../../lib/tenant-schemas.ts';
import { bff } from './bff.ts';
import { InvitationsCard } from './invitations-card.tsx';
import { InviteDialog } from './invite-dialog.tsx';
import { MemberRow } from './member-row.tsx';

// The members of one tenant and its open invitations, read, invited, given another role and removed
// through the backend-for-frontend (/api/tenants/...), which adds the user's token on the server.
// The tenancy service keeps the memberships and the invitations (docs/adr/0024, 0035) and reads the
// names from Keycloak (docs/adr/0052), the access service keeps the roles: each decides what the
// user may do, and the access service keeps its rules (no escalation, the last owner stays).

export function MembersPanel({
  tenantSlug,
  you,
  mayManage,
}: {
  readonly tenantSlug: string;
  /** The signed-in user's id, to mark their own row. */
  readonly you: string;
  /** Whether the user may manage members (tenancy.members.manage): only then, the invitations. */
  readonly mayManage: boolean;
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
    <>
      <Card id="members">
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            {t('title')}
            {members.data !== undefined && (
              <Badge variant="secondary" data-testid="member-count">
                {t('count', { count: members.data.items.length })}
              </Badge>
            )}
          </CardTitle>
          <CardDescription>{t('description')}</CardDescription>
          <CardAction>
            {mayManage && (
              <InviteDialog tenantSlug={tenantSlug} choices={choices} roles={roles.status} />
            )}
          </CardAction>
        </CardHeader>
        <CardContent>
          {members.isPending && (
            <p role="status" className="text-sm text-muted-foreground">
              {t('loading')}
            </p>
          )}
          {members.isError && <Alert variant="destructive">{t('loadFailed')}</Alert>}
          {members.data !== undefined && (
            <ul className="flex flex-col divide-y" data-testid="tenant-members">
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
        </CardContent>
      </Card>
      {mayManage && <InvitationsCard tenantSlug={tenantSlug} roles={roles.data} />}
    </>
  );
}
