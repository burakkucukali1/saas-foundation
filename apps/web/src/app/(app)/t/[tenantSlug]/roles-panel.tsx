'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Checkbox,
  Field,
  FieldDescription,
  FieldError,
  Input,
  Label,
} from '@workspace/ui';
import { apiPath, createApiClient } from '@workspace/web-core';
import { useTranslations } from 'next-intl';
import { useId, useState, type ReactNode, type SyntheticEvent } from 'react';
import { failureReason } from '../../../../lib/failure.ts';
import { canSubmit, editable, toggled } from '../../../../lib/role-form.ts';
import {
  roleSchema,
  rolesQueryKey,
  rolesSchema,
  type NewRole,
  type Role,
} from '../../../../lib/tenant-schemas.ts';
import { useToasts } from '../../../_shell/use-toasts.ts';
import { RoleBadge } from './role-badge.tsx';

// The roles of one tenant, read, created, edited and deleted through the backend-for-frontend
// (/api/tenants/...), which adds the user's token on the server. The access service decides what
// the user may do: the form offers every permission of the catalog, and the service refuses one
// the user does not hold (no escalation).

function bff(): ReturnType<typeof createApiClient> {
  return createApiClient({ baseUrl: window.location.origin });
}

/** The name field and the permission checkboxes, shared by the create and the edit form. */
function RoleFields({
  name,
  onName,
  nameProblem,
  permissions,
  chosen,
  onChosen,
}: {
  readonly name: string;
  readonly onName: (name: string) => void;
  /** What is wrong with the name, shown next to it. */
  readonly nameProblem?: string | undefined;
  readonly permissions: readonly string[];
  readonly chosen: readonly string[];
  readonly onChosen: (chosen: string[]) => void;
}): ReactNode {
  const t = useTranslations('tenant.roles.create');
  const nameId = useId();
  const hintId = useId();
  const problemId = useId();
  const permissionsHintId = useId();
  return (
    <>
      <Field>
        <Label htmlFor={nameId}>{t('name')}</Label>
        <Input
          id={nameId}
          name="name"
          value={name}
          required
          maxLength={63}
          autoComplete="off"
          aria-describedby={nameProblem === undefined ? hintId : `${hintId} ${problemId}`}
          aria-invalid={nameProblem !== undefined}
          onChange={(event) => {
            onName(event.target.value);
          }}
        />
        <FieldDescription id={hintId}>{t('nameHint')}</FieldDescription>
        {nameProblem !== undefined && <FieldError id={problemId}>{nameProblem}</FieldError>}
      </Field>
      <fieldset className="flex min-w-0 flex-col gap-2" aria-describedby={permissionsHintId}>
        <legend className="text-sm font-medium">{t('permissions')}</legend>
        <FieldDescription id={permissionsHintId}>{t('permissionsHint')}</FieldDescription>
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
                <code className="min-w-0 text-sm wrap-anywhere">{key}</code>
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
  const reasons = useTranslations('errors.reasons');
  const toasts = useToasts();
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
      toasts.success(t('created'));
      setName('');
      setChosen([]);
      await queryClient.invalidateQueries({ queryKey: rolesQueryKey(tenantSlug) });
    },
    onError: (error) => {
      // A taken name is said at the field.
      if (failureReason(error) === 'nameTaken') return;
      toasts.failure(error, t('failed'), { denied: t('denied') });
    },
  });
  const taken = create.isError && failureReason(create.error) === 'nameTaken';

  function submit(event: SyntheticEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!canSubmit(name, chosen)) return;
    create.mutate({ name, permissions: chosen });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate aria-labelledby={titleId}>
      <h3 id={titleId} className="text-sm font-medium">
        {t('title')}
      </h3>
      <RoleFields
        name={name}
        onName={(next) => {
          if (create.isError) create.reset();
          setName(next);
        }}
        nameProblem={taken ? reasons('nameTaken') : undefined}
        permissions={permissions}
        chosen={chosen}
        onChosen={setChosen}
      />
      <div>
        <Button type="submit" disabled={create.isPending || !canSubmit(name, chosen)}>
          {create.isPending ? t('submitting') : t('submit')}
        </Button>
      </div>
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
  const reasons = useTranslations('errors.reasons');
  const toasts = useToasts();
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
      toasts.success(t('saved'));
      await queryClient.invalidateQueries({ queryKey: rolesQueryKey(tenantSlug) });
      onSaved();
    },
    onError: (error) => {
      if (failureReason(error) === 'nameTaken') return;
      toasts.failure(error, t('failed'), { denied: t('denied') });
    },
  });
  const taken = update.isError && failureReason(update.error) === 'nameTaken';

  function submit(event: SyntheticEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!canSubmit(name, chosen)) return;
    update.mutate({ name, permissions: chosen });
  }

  return (
    <form
      className="flex flex-col gap-4 rounded-md border p-4"
      onSubmit={submit}
      noValidate
      aria-labelledby={titleId}
    >
      <h4 id={titleId} className="text-sm font-medium">
        {t('title', { name: role.name })}
      </h4>
      <RoleFields
        name={name}
        onName={(next) => {
          if (update.isError) update.reset();
          setName(next);
        }}
        nameProblem={taken ? reasons('nameTaken') : undefined}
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
    </form>
  );
}

/** The button that deletes a role, and the question before it does. */
function DeleteRole({
  name,
  disabled,
  onDelete,
}: {
  readonly name: string;
  readonly disabled: boolean;
  readonly onDelete: () => void;
}): ReactNode {
  const t = useTranslations('tenant.roles.delete');
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="outline" size="sm" disabled={disabled} aria-label={t('label', { name })}>
          {t('submit')}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">
            {t('confirm.title', { name })}
          </AlertDialogTitle>
          <AlertDialogDescription>{t('confirm.description')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('confirm.cancel')}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onDelete}>
            {t('confirm.submit')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function RolesPanel({ tenantSlug }: { readonly tenantSlug: string }): ReactNode {
  const t = useTranslations('tenant.roles');
  const toasts = useToasts();
  const queryClient = useQueryClient();
  const sectionId = useId();
  const [editing, setEditing] = useState<string | undefined>(undefined);

  const roles = useQuery({
    queryKey: rolesQueryKey(tenantSlug),
    queryFn: () => bff().get(apiPath`/api/tenants/${tenantSlug}/roles`, rolesSchema),
  });

  const remove = useMutation({
    mutationFn: (role: Role) =>
      bff().request('DELETE', apiPath`/api/tenants/${tenantSlug}/roles/${role.id}`),
    onSuccess: (_answer, role) => {
      toasts.success(t('delete.done', { name: role.name }));
    },
    onError: (error) => {
      toasts.failure(error, t('delete.failed'), {
        denied: t('delete.denied'),
        conflict: t('delete.conflict'),
      });
    },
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
        {roles.isPending && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('loading')}
          </p>
        )}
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
                    <RoleBadge kind="system">{role.key}</RoleBadge>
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
                        <RoleBadge kind="tenant">{role.name}</RoleBadge>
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
                              setEditing(editing === role.id ? undefined : role.id);
                            }}
                          >
                            {t('edit.submit')}
                          </Button>
                          <DeleteRole
                            name={role.name}
                            disabled={remove.isPending}
                            onDelete={() => {
                              remove.mutate(role);
                            }}
                          />
                        </span>
                      </div>
                      {editing === role.id && (
                        <EditRole
                          tenantSlug={tenantSlug}
                          role={role}
                          permissions={roles.data.permissions}
                          onSaved={() => {
                            setEditing(undefined);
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
            <CreateRole tenantSlug={tenantSlug} permissions={roles.data.permissions} />
          </>
        )}
      </CardContent>
    </Card>
  );
}
