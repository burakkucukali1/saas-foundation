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
  Checkbox,
  Input,
  Label,
} from '@workspace/ui';
import { ApiError, apiPath, createApiClient } from '@workspace/web-core';
import { useTranslations } from 'next-intl';
import { useId, useState, type ReactNode, type SyntheticEvent } from 'react';
import { canSubmit, editable, refusal, toggled } from '../../../../lib/role-form.ts';
import {
  roleSchema,
  rolesQueryKey,
  rolesSchema,
  type NewRole,
  type Role,
} from '../../../../lib/tenant-schemas.ts';

// The roles of one tenant, read, created, edited and deleted through the backend-for-frontend
// (/api/tenants/...), which adds the user's token on the server. The access service decides what
// the user may do: the form offers every permission of the catalog, and the service refuses one
// the user does not hold (no escalation).

function bff(): ReturnType<typeof createApiClient> {
  return createApiClient({ baseUrl: window.location.origin });
}

function statusOf(error: unknown): number | undefined {
  return error instanceof ApiError ? error.status : undefined;
}

/** The name field and the permission checkboxes, shared by the create and the edit form. */
function RoleFields({
  name,
  onName,
  permissions,
  chosen,
  onChosen,
}: {
  readonly name: string;
  readonly onName: (name: string) => void;
  readonly permissions: readonly string[];
  readonly chosen: readonly string[];
  readonly onChosen: (chosen: string[]) => void;
}): ReactNode {
  const t = useTranslations('tenant.roles.create');
  const nameId = useId();
  const hintId = useId();
  const permissionsHintId = useId();
  return (
    <>
      <div className="flex flex-col gap-1">
        <Label htmlFor={nameId}>{t('name')}</Label>
        <Input
          id={nameId}
          name="name"
          value={name}
          required
          maxLength={63}
          autoComplete="off"
          aria-describedby={hintId}
          onChange={(event) => {
            onName(event.target.value);
          }}
        />
        <p id={hintId} className="text-sm text-muted-foreground">
          {t('nameHint')}
        </p>
      </div>
      <fieldset className="flex flex-col gap-2" aria-describedby={permissionsHintId}>
        <legend className="text-sm font-medium">{t('permissions')}</legend>
        <p id={permissionsHintId} className="text-sm text-muted-foreground">
          {t('permissionsHint')}
        </p>
        <ul className="grid gap-2 sm:grid-cols-2">
          {permissions.map((key) => (
            <li key={key}>
              <Label className="flex items-center gap-2">
                <Checkbox
                  name="permissions"
                  value={key}
                  checked={chosen.includes(key)}
                  onCheckedChange={(checked) => {
                    onChosen(toggled(chosen, key, checked === true));
                  }}
                />
                <code className="text-sm">{key}</code>
              </Label>
            </li>
          ))}
        </ul>
      </fieldset>
    </>
  );
}

function CreateRole({
  tenantSlug,
  permissions,
}: {
  readonly tenantSlug: string;
  readonly permissions: readonly string[];
}): ReactNode {
  const t = useTranslations('tenant.roles.create');
  const queryClient = useQueryClient();
  const titleId = useId();
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);

  const create = useMutation({
    mutationFn: (role: NewRole) =>
      bff().request('POST', apiPath`/api/tenants/${tenantSlug}/roles`, {
        body: role,
        schema: roleSchema,
      }),
    onSuccess: async () => {
      setName('');
      setChosen([]);
      await queryClient.invalidateQueries({ queryKey: rolesQueryKey(tenantSlug) });
    },
  });

  function submit(event: SyntheticEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!canSubmit(name, chosen)) return;
    create.mutate({ name, permissions: chosen });
  }

  const refused = refusal(statusOf(create.error));
  return (
    <form className="flex flex-col gap-3" onSubmit={submit} noValidate aria-labelledby={titleId}>
      <h3 id={titleId} className="text-sm font-medium">
        {t('title')}
      </h3>
      <RoleFields
        name={name}
        onName={setName}
        permissions={permissions}
        chosen={chosen}
        onChosen={setChosen}
      />
      <div>
        <Button type="submit" disabled={create.isPending || !canSubmit(name, chosen)}>
          {create.isPending ? t('submitting') : t('submit')}
        </Button>
      </div>
      {create.isSuccess && <Alert>{t('created')}</Alert>}
      {create.isError && (
        <Alert variant="destructive">
          {refused === 'conflict' ? t('exists') : refused === 'denied' ? t('denied') : t('failed')}
        </Alert>
      )}
    </form>
  );
}

function EditRole({
  tenantSlug,
  role,
  permissions,
  onSaved,
  onCancel,
}: {
  readonly tenantSlug: string;
  readonly role: Role;
  readonly permissions: readonly string[];
  readonly onSaved: () => void;
  readonly onCancel: () => void;
}): ReactNode {
  const t = useTranslations('tenant.roles.edit');
  const queryClient = useQueryClient();
  const titleId = useId();
  const [name, setName] = useState(role.name);
  const [chosen, setChosen] = useState(() => editable(permissions, role.permissions));

  const update = useMutation({
    mutationFn: (edited: NewRole) =>
      bff().request('PUT', apiPath`/api/tenants/${tenantSlug}/roles/${role.id}`, {
        body: edited,
        schema: roleSchema,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: rolesQueryKey(tenantSlug) });
      onSaved();
    },
  });

  function submit(event: SyntheticEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!canSubmit(name, chosen)) return;
    update.mutate({ name, permissions: chosen });
  }

  return (
    <form
      className="flex flex-col gap-3 rounded-md border border-border p-4"
      onSubmit={submit}
      noValidate
      aria-labelledby={titleId}
    >
      <h4 id={titleId} className="text-sm font-medium">
        {t('title', { name: role.name })}
      </h4>
      <RoleFields
        name={name}
        onName={setName}
        permissions={permissions}
        chosen={chosen}
        onChosen={setChosen}
      />
      <div className="flex gap-2">
        <Button type="submit" disabled={update.isPending || !canSubmit(name, chosen)}>
          {update.isPending ? t('saving') : t('save')}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('cancel')}
        </Button>
      </div>
      {update.isError && <Alert variant="destructive">{t(refusal(statusOf(update.error)))}</Alert>}
    </form>
  );
}

export function RolesPanel({ tenantSlug }: { readonly tenantSlug: string }): ReactNode {
  const t = useTranslations('tenant.roles');
  const queryClient = useQueryClient();
  const sectionId = useId();
  const [editing, setEditing] = useState<string | undefined>(undefined);
  const [saved, setSaved] = useState(false);

  const roles = useQuery({
    queryKey: rolesQueryKey(tenantSlug),
    queryFn: () => bff().get(apiPath`/api/tenants/${tenantSlug}/roles`, rolesSchema),
  });

  const remove = useMutation({
    mutationFn: (roleId: string) =>
      bff().request('DELETE', apiPath`/api/tenants/${tenantSlug}/roles/${roleId}`),
    // Also after a refusal: a role changed meanwhile (409) is shown as it is now.
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: rolesQueryKey(tenantSlug) });
    },
  });

  return (
    <Card id="roles">
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {roles.isPending && <p className="text-muted-foreground">{t('loading')}</p>}
        {roles.isError && <Alert variant="destructive">{t('loadFailed')}</Alert>}
        {roles.data !== undefined && (
          <>
            <section className="flex flex-col gap-2" aria-labelledby={`${sectionId}-system`}>
              <h3 id={`${sectionId}-system`} className="text-sm font-medium">
                {t('system')}
              </h3>
              <ul className="flex flex-wrap gap-2">
                {roles.data.systemRoles.map((role) => (
                  <li key={role.key}>
                    <Badge variant="secondary">{role.key}</Badge>
                  </li>
                ))}
              </ul>
            </section>
            <section className="flex flex-col gap-2" aria-labelledby={`${sectionId}-own`}>
              <h3 id={`${sectionId}-own`} className="text-sm font-medium">
                {t('own')}
              </h3>
              {roles.data.items.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('none')}</p>
              ) : (
                <ul className="flex flex-col gap-2" data-testid="tenant-roles">
                  {roles.data.items.map((role) => (
                    <li key={role.id} className="flex flex-col gap-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span>{role.name}</span>
                        <span className="flex items-center gap-2">
                          <span className="text-sm text-muted-foreground">
                            {t('permissionCount', { count: role.permissions.length })}
                          </span>
                          <Button
                            variant="outline"
                            size="sm"
                            aria-label={t('edit.label', { name: role.name })}
                            aria-expanded={editing === role.id}
                            onClick={() => {
                              setSaved(false);
                              setEditing(editing === role.id ? undefined : role.id);
                            }}
                          >
                            {t('edit.submit')}
                          </Button>
                          <Button
                            variant="outline"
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
                      </div>
                      {editing === role.id && (
                        <EditRole
                          tenantSlug={tenantSlug}
                          role={role}
                          permissions={roles.data.permissions}
                          onSaved={() => {
                            setEditing(undefined);
                            setSaved(true);
                          }}
                          onCancel={() => {
                            setEditing(undefined);
                          }}
                        />
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {saved && <Alert>{t('edit.saved')}</Alert>}
            {remove.isError && (
              <Alert variant="destructive">{t(`delete.${refusal(statusOf(remove.error))}`)}</Alert>
            )}
            <CreateRole tenantSlug={tenantSlug} permissions={roles.data.permissions} />
          </>
        )}
      </CardContent>
    </Card>
  );
}
