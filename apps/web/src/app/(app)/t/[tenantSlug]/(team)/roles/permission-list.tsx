'use client';

import type { ReactNode } from 'react';
import { usePermissionWords } from './use-permission-words.ts';

/** What a role allows, in words, for who only reads it. */
export function PermissionList({
  permissions,
  label,
}: {
  readonly permissions: readonly string[];
  readonly label: string;
}): ReactNode {
  const words = usePermissionWords();
  return (
    <ul className="flex flex-col gap-1 text-sm" aria-label={label}>
      {permissions.map((key) => {
        const { label: name, description } = words.permission(key);
        return (
          <li key={key}>
            {name}
            {description !== undefined && (
              <span className="text-muted-foreground"> – {description}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
