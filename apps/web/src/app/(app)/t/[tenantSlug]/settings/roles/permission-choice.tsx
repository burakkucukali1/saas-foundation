'use client';

import { Checkbox, FieldDescription, FieldError, Label } from '@workspace/ui';
import { useTranslations } from 'next-intl';
import { useId, type ReactNode } from 'react';
import { byArea, toggled } from '../../../../../../lib/role-form.ts';
import { usePermissionWords } from './use-permission-words.ts';

/** One permission to choose: its name, and under it what it allows. */
function PermissionCheckbox({
  permission,
  checked,
  onChecked,
}: {
  readonly permission: string;
  readonly checked: boolean;
  readonly onChecked: (checked: boolean) => void;
}): ReactNode {
  const { label, description } = usePermissionWords().permission(permission);
  const id = useId();
  return (
    <div className="flex items-start gap-2">
      <Checkbox
        id={id}
        name="permissions"
        value={permission}
        aria-describedby={description === undefined ? undefined : `${id}-description`}
        checked={checked}
        onCheckedChange={(next) => {
          onChecked(next === true);
        }}
      />
      <div className="flex min-w-0 flex-col gap-1">
        <Label htmlFor={id}>{label}</Label>
        {description !== undefined && (
          <p id={`${id}-description`} className="text-sm text-muted-foreground">
            {description}
          </p>
        )}
      </div>
    </div>
  );
}

/** What a role allows, as checkboxes grouped by area. */
export function PermissionChoice({
  permissions,
  chosen,
  onChosen,
  missing,
}: {
  readonly permissions: readonly string[];
  readonly chosen: readonly string[];
  readonly onChosen: (chosen: string[]) => void;
  /** Says that one has to be chosen. */
  readonly missing: boolean;
}): ReactNode {
  const t = useTranslations('tenant.roles');
  const words = usePermissionWords();
  const id = useId();
  return (
    <fieldset
      className="flex min-w-0 flex-col gap-4"
      aria-describedby={missing ? `${id}-hint ${id}-problem` : `${id}-hint`}
    >
      <legend className="text-sm font-medium">{t('create.permissions')}</legend>
      <FieldDescription id={`${id}-hint`}>{t('create.permissionsHint')}</FieldDescription>
      {byArea(permissions).map(([area, keys]) => (
        <fieldset key={area} className="flex min-w-0 flex-col gap-2">
          <legend className="text-sm font-medium text-muted-foreground">{words.area(area)}</legend>
          <ul className="grid gap-3 sm:grid-cols-2">
            {keys.map((key) => (
              <li key={key}>
                <PermissionCheckbox
                  permission={key}
                  checked={chosen.includes(key)}
                  onChecked={(checked) => {
                    onChosen(toggled(chosen, key, checked));
                  }}
                />
              </li>
            ))}
          </ul>
        </fieldset>
      ))}
      {missing && <FieldError id={`${id}-problem`}>{t('form.permissionsMissing')}</FieldError>}
    </fieldset>
  );
}
