'use client';

import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { DEFAULT_LOCALE, type Locale } from '../../../../../../i18n/locales.ts';
import {
  draftOf,
  editable,
  firstProblem,
  nameProblems,
  namesInUse,
} from '../../../../../../lib/role-form.ts';
import type { NewRole, Role, Roles } from '../../../../../../lib/tenant-schemas.ts';
import { PermissionChoice } from './permission-choice.tsx';
import { RoleNames } from './role-names.tsx';

/**
 * The form of a role: its names and what it allows. Used to make one and to change one; `children`
 * are the buttons. A submit with a problem sends nothing: it opens the first tab that has one.
 */
export function RoleForm({
  roles,
  role,
  labelledBy,
  className,
  onRole,
  children,
}: {
  readonly roles: Roles;
  /** The role to change; absent: a new one. */
  readonly role?: Role;
  readonly labelledBy: string;
  readonly className: string;
  readonly onRole: (role: NewRole) => void;
  readonly children: ReactNode;
}): ReactNode {
  const t = useTranslations('tenant.roles.form');
  const [names, setNames] = useState(() => draftOf(role?.names));
  const [chosen, setChosen] = useState(() => editable(roles.permissions, role?.permissions ?? []));
  const [tab, setTab] = useState<Locale>(DEFAULT_LOCALE);
  const [submitted, setSubmitted] = useState(false);
  const problems = nameProblems(names, namesInUse(roles, role?.id));
  return (
    <form
      className={className}
      noValidate
      aria-labelledby={labelledBy}
      onSubmit={(event) => {
        event.preventDefault();
        setSubmitted(true);
        const first = firstProblem(problems);
        if (first !== undefined) setTab(first);
        else if (chosen.length > 0) onRole({ names, permissions: chosen });
      }}
    >
      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className="text-sm font-medium">{t('names')}</legend>
        <RoleNames
          names={names}
          onNames={setNames}
          problems={problems}
          submitted={submitted}
          tab={tab}
          onTab={setTab}
        />
      </fieldset>
      <PermissionChoice
        permissions={roles.permissions}
        chosen={chosen}
        onChosen={setChosen}
        missing={submitted && chosen.length === 0}
      />
      {children}
    </form>
  );
}
