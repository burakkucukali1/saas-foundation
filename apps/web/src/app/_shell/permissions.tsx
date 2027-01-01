'use client';

import type { Permission } from '@workspace/contracts';
import { createContext, use, useCallback, useMemo, type ReactNode } from 'react';

// What the user may do in the workspace shown, for the whole page (docs/adr/0058). The list comes
// from the access service through the server (permissionsOf); nothing here decides anything. It only
// keeps controls out of sight that a service would refuse, and each service still checks every
// request itself. Without a provider nobody may do anything.

const Permissions = createContext<ReadonlySet<string>>(new Set());

export function PermissionsProvider({
  held,
  children,
}: {
  readonly held: readonly string[];
  readonly children: ReactNode;
}): ReactNode {
  const permissions = useMemo(() => new Set(held), [held]);
  return <Permissions value={permissions}>{children}</Permissions>;
}

/** Asks whether the user holds every one of the permissions named. */
export function useMay(): (...needed: readonly Permission[]) => boolean {
  const held = use(Permissions);
  return useCallback((...needed) => needed.every((permission) => held.has(permission)), [held]);
}

/** Shows its content only to a user who holds every one of these permissions. */
export function Can({
  all,
  children,
}: {
  readonly all: readonly Permission[];
  readonly children: ReactNode;
}): ReactNode {
  return useMay()(...all) ? children : null;
}
