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
  ROLE_NAME,
  roleSchema,
  rolesQueryKey,
  rolesSchema,
  type NewRole,
} from '../../../lib/tenant-schemas.ts';

// The roles of one tenant, read, created and deleted through the backend-for-frontend (/api/tenants/...),
// which adds the user's token on the server. The access service decides what the user may do.

function bff(): ReturnType<typeof createApiClient> {
  return createApiClient({ baseUrl: window.location.origin });
}

export function RolesPanel({ tenantSlug }: { readonly tenantSlug: string }): ReactNode {
  const t = useTranslations('tenant.roles');
  const queryClient = useQueryClient();
  const nameId = useId();
  const permissionId = useId();
  const hintId = useId();
  const [name, setName] = useState('');
  const [permission, setPermission] = useState('');

  const roles = useQuery({
    queryKey: rolesQueryKey(tenantSlug),
    queryFn: () => bff().get(apiPath`/api/tenants/${tenantSlug}/roles`, rolesSchema),
  });

  const create = useMutation({
    mutationFn: (role: NewRole) =>
      bff().request('POST', apiPath`/api/tenants/${tenantSlug}/roles`, {
        body: role,
        schema: roleSchema,
      }),
    onSuccess: async () => {
      setName('');
      await queryClient.invalidateQueries({ queryKey: rolesQueryKey(tenantSlug) });
    },
  });

  const remove = useMutation({
    mutationFn: (roleId: string) =>
      bff().request('DELETE', apiPath`/api/tenants/${tenantSlug}/roles/${roleId}`),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: rolesQueryKey(tenantSlug) });
    },
  });

  const permissions = [
    ...new Set(roles.data?.systemRoles.flatMap((role) => role.permissions) ?? []),
  ].sort();
  const chosen = permission === '' ? (permissions[0] ?? '') : permission;

  function submit(event: SyntheticEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!ROLE_NAME.test(name) || chosen === '') return;
    create.mutate({ name, permissions: [chosen] });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {roles.isPending && <p className="text-muted-foreground">{t('loading')}</p>}
        {roles.isError && <Alert variant="danger">{t('loadFailed')}</Alert>}
        {roles.data !== undefined && (
          <>
            <section className="flex flex-col gap-2" aria-labelledby={`${nameId}-system`}>
              <h3 id={`${nameId}-system`} className="text-sm font-medium">
                {t('system')}
              </h3>
              <ul className="flex flex-wrap gap-2">
                {roles.data.systemRoles.map((role) => (
                  <li key={role.key}>
                    <Badge>{role.key}</Badge>
                  </li>
                ))}
              </ul>
            </section>
            <section className="flex flex-col gap-2" aria-labelledby={`${nameId}-own`}>
              <h3 id={`${nameId}-own`} className="text-sm font-medium">
                {t('own')}
              </h3>
              {roles.data.items.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('none')}</p>
              ) : (
                <ul className="flex flex-col gap-1" data-testid="tenant-roles">
                  {roles.data.items.map((role) => (
                    <li key={role.id} className="flex items-center justify-between gap-2">
                      <span>{role.name}</span>
                      <span className="flex items-center gap-2">
                        <span className="text-sm text-muted-foreground">
                          {t('permissionCount', { count: role.permissions.length })}
                        </span>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={remove.isPending}
                          aria-label={t('delete.label', { name: role.name })}
                          onClick={() => {
                            remove.mutate(role.id);
                          }}
                        >
                          {t('delete.submit')}
                        </Button>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {remove.isError && <Alert variant="danger">{t('delete.failed')}</Alert>}
            <form className="flex flex-col gap-3" onSubmit={submit} noValidate>
              <h3 className="text-sm font-medium">{t('create.title')}</h3>
              <div className="flex flex-col gap-1">
                <Label htmlFor={nameId}>{t('create.name')}</Label>
                <Input
                  id={nameId}
                  name="name"
                  value={name}
                  required
                  maxLength={63}
                  autoComplete="off"
                  aria-describedby={hintId}
                  onChange={(event) => {
                    setName(event.target.value);
                  }}
                />
                <p id={hintId} className="text-sm text-muted-foreground">
                  {t('create.nameHint')}
                </p>
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor={permissionId}>{t('create.permission')}</Label>
                <Select
                  id={permissionId}
                  value={chosen}
                  onChange={(event) => {
                    setPermission(event.target.value);
                  }}
                >
                  {permissions.map((key) => (
                    <option key={key} value={key}>
                      {key}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <Button type="submit" disabled={create.isPending || !ROLE_NAME.test(name)}>
                  {create.isPending ? t('create.submitting') : t('create.submit')}
                </Button>
              </div>
              {create.isSuccess && <Alert>{t('create.created')}</Alert>}
              {create.isError && (
                <Alert variant="danger">
                  {create.error instanceof ApiError && create.error.status === 409
                    ? t('create.exists')
                    : t('create.failed')}
                </Alert>
              )}
            </form>
          </>
        )}
      </CardContent>
    </Card>
  );
}
