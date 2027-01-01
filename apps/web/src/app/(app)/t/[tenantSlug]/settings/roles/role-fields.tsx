'use client';

import { Checkbox, Field, FieldDescription, FieldError, Input, Label } from '@workspace/ui';
import { useTranslations } from 'next-intl';
import { useId, type ReactNode } from 'react';
import { toggled } from '../../../../../../lib/role-form.ts';

/** The name field and the permission checkboxes, shared by the create and the edit form. */
export function RoleFields({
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
