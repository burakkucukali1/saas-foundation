'use client';

import { Badge } from '@workspace/ui';
import type { ReactNode } from 'react';

/**
 * A role, looking the same wherever it is named (docs/adr/0054): the foundation's own roles stand
 * out, a workspace's are quiet, and none is an outline.
 */
export function RoleBadge({
  kind,
  children,
}: {
  readonly kind: 'system' | 'tenant' | 'none';
  readonly children: ReactNode;
}): ReactNode {
  const variant = { system: 'default', tenant: 'secondary', none: 'outline' } as const;
  return (
    <Badge variant={variant[kind]} className="max-w-full shrink whitespace-normal wrap-anywhere">
      {children}
    </Badge>
  );
}
