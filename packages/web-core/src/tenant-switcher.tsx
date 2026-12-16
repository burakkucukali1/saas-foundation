'use client';

import { Label, Select } from '@workspace/ui';
import { useRouter } from 'next/navigation';
import { useId, type ReactNode } from 'react';

export interface TenantChoice {
  readonly slug: string;
  readonly name: string;
}

export interface TenantSwitcherProps {
  /** The signed-in user's tenants, as the backend-for-frontend listed them. */
  readonly tenants: readonly TenantChoice[];
  readonly current: string;
  readonly label: string;
  /** The page of a tenant, such as (slug) => `/t/${slug}`. */
  readonly hrefOf: (slug: string) => string;
}

/**
 * Moves to another tenant's page. It only navigates: the server resolves the tenant from the URL
 * and checks the membership again (docs/adr/0010), so the choice here grants nothing.
 */
export function TenantSwitcher({
  tenants,
  current,
  label,
  hrefOf,
}: TenantSwitcherProps): ReactNode {
  const router = useRouter();
  const id = useId();
  return (
    <div className="flex items-center gap-2">
      <Label htmlFor={id} className="shrink-0">
        {label}
      </Label>
      <Select
        id={id}
        value={current}
        onChange={(event) => {
          const slug = event.target.value;
          if (slug !== current && tenants.some((tenant) => tenant.slug === slug)) {
            router.push(hrefOf(slug));
          }
        }}
      >
        {tenants.map((tenant) => (
          <option key={tenant.slug} value={tenant.slug}>
            {tenant.name}
          </option>
        ))}
      </Select>
    </div>
  );
}
