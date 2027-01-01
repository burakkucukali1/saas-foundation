'use client';

import { Avatar, AvatarFallback } from '@workspace/ui';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { initialsOf } from '../../../../../../lib/initials.ts';
import {
  isOwnerRole,
  memberLabel,
  roleLabel,
  roleValue,
  type RoleChoice,
} from '../../../../../../lib/member-form.ts';
import type { Member, Roles } from '../../../../../../lib/tenant-schemas.ts';
import { Can } from '../../../../../_shell/permissions.tsx';
import { RoleBadge } from '../../role-badge.tsx';
import { ChangeRoleDialog } from './change-role-dialog.tsx';
import { RemoveMemberDialog } from './remove-member-dialog.tsx';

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
  rolesStatus,
  choices,
  isYou,
}: {
  readonly tenantSlug: string;
  readonly member: Member;
  readonly roles: Roles | undefined;
  /** Whether the roles are there: without them no other can be given. */
  readonly rolesStatus: 'pending' | 'error' | 'success';
  readonly choices: readonly RoleChoice[];
  readonly isYou: boolean;
}): ReactNode {
  const t = useTranslations('tenant.members');
  const locale = useLocale();
  const isOwner = member.roles.some(isOwnerRole);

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
              {roleLabel(role, roles, locale)}
            </RoleBadge>
          ))}
        </span>
        {/* The owner stays the owner (docs/adr/0057, 0059): nothing to change or to remove. */}
        {!isOwner && (
          <span className="flex items-center gap-1">
            <Can all={['access.assignments.manage']}>
              <ChangeRoleDialog
                tenantSlug={tenantSlug}
                member={member}
                choices={choices}
                roles={rolesStatus}
              />
            </Can>
            {/* Removing takes the member's roles away first. */}
            <Can all={['tenancy.members.manage', 'access.assignments.manage']}>
              <RemoveMemberDialog tenantSlug={tenantSlug} member={member} />
            </Can>
          </span>
        )}
      </div>
    </li>
  );
}
