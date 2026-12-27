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
  Select,
} from '@workspace/ui';
import { ApiError, apiPath, createApiClient } from '@workspace/web-core';
import { useTranslations } from 'next-intl';
import { useId, useState, type ReactNode, type SyntheticEvent } from 'react';
import {
  roleChoices,
  roleFromValue,
  roleLabel,
  roleValue,
  type RoleChoice,
} from '../../../lib/member-form.ts';
import { refusal } from '../../../lib/role-form.ts';
import {
  membersQueryKey,
  membersSchema,
  rolesQueryKey,
  rolesSchema,
  SUBJECT,
  type Member,
  type Roles,
} from '../../../lib/tenant-schemas.ts';

// The members of one tenant, read, added, given another role and removed through the
// backend-for-frontend (/api/tenants/...), which adds the user's token on the server. The tenancy
// service keeps the memberships, the access service the roles (docs/adr/0024): each decides what
// the user may do, and the access service keeps its rules (no escalation, the last owner stays).

function bff(): ReturnType<typeof createApiClient> {
  return createApiClient({ baseUrl: window.location.origin });
}

function statusOf(error: unknown): number | undefined {
  return error instanceof ApiError ? error.status : undefined;
}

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
  const queryClient = useQueryClient();
  const roleId = useId();
  const current = member.roles[0];
  const [chosen, setChosen] = useState(current === undefined ? '' : roleValue(current));

  const refresh = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: membersQueryKey(tenantSlug) });
  };
  const change = useMutation({
    mutationFn: (value: string) =>
      bff().request('PUT', apiPath`/api/tenants/${tenantSlug}/members/${member.subject}`, {
        body: { role: roleFromValue(value) },
      }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: () =>
      bff().request('DELETE', apiPath`/api/tenants/${tenantSlug}/members/${member.subject}`),
    onSuccess: refresh,
  });
  const failed = change.isError ? change.error : remove.isError ? remove.error : undefined;
  const reason = refusal(statusOf(failed));

  return (
    <li className="flex flex-col gap-2" data-testid="tenant-member">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex flex-wrap items-center gap-2">
          <code className="text-sm">{member.subject}</code>
          {isYou && <Badge>{t('you')}</Badge>}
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
          <Select
            id={roleId}
            value={chosen}
            onChange={(event) => {
              setChosen(event.target.value);
            }}
          >
            {chosen === '' && <option value="">{t('chooseRole')}</option>}
            {choices.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </Select>
          <Button
            variant="secondary"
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
            variant="secondary"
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
      {failed !== undefined && (
        <Alert variant="danger">
          {change.isError ? t(`change.${reason}`) : t(`remove.${reason}`)}
        </Alert>
      )}
    </li>
  );
}

function AddMember({
  tenantSlug,
  choices,
}: {
  readonly tenantSlug: string;
  readonly choices: readonly RoleChoice[];
}): ReactNode {
  const t = useTranslations('tenant.members.add');
  const queryClient = useQueryClient();
  const titleId = useId();
  const subjectId = useId();
  const hintId = useId();
  const roleId = useId();
  const [subject, setSubject] = useState('');
  const [role, setRole] = useState('');
  const chosen = role === '' ? (choices[0]?.value ?? '') : role;

  const add = useMutation({
    mutationFn: () =>
      bff().request('POST', apiPath`/api/tenants/${tenantSlug}/members`, {
        body: { subject: subject.trim(), role: roleFromValue(chosen) },
      }),
    onSuccess: async () => {
      setSubject('');
      await queryClient.invalidateQueries({ queryKey: membersQueryKey(tenantSlug) });
    },
  });
  const ready = SUBJECT.test(subject.trim()) && roleFromValue(chosen) !== undefined;

  function submit(event: SyntheticEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (ready) add.mutate();
  }

  return (
    <form className="flex flex-col gap-3" onSubmit={submit} noValidate aria-labelledby={titleId}>
      <h3 id={titleId} className="text-sm font-medium">
        {t('title')}
      </h3>
      <div className="flex flex-col gap-1">
        <Label htmlFor={subjectId}>{t('subject')}</Label>
        <Input
          id={subjectId}
          name="subject"
          value={subject}
          required
          maxLength={255}
          autoComplete="off"
          spellCheck={false}
          aria-describedby={hintId}
          onChange={(event) => {
            setSubject(event.target.value);
          }}
        />
        <p id={hintId} className="text-sm text-muted-foreground">
          {t('subjectHint')}
        </p>
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor={roleId}>{t('role')}</Label>
        <Select
          id={roleId}
          value={chosen}
          onChange={(event) => {
            setRole(event.target.value);
          }}
        >
          {choices.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </Select>
      </div>
      <div>
        <Button type="submit" disabled={add.isPending || !ready}>
          {add.isPending ? t('submitting') : t('submit')}
        </Button>
      </div>
      {add.isSuccess && <Alert>{t('added')}</Alert>}
      {add.isError && <Alert variant="danger">{t(refusal(statusOf(add.error)))}</Alert>}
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
        {members.isError && <Alert variant="danger">{t('loadFailed')}</Alert>}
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
        <AddMember tenantSlug={tenantSlug} choices={choices} />
      </CardContent>
    </Card>
  );
}
