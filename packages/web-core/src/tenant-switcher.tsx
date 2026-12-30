'use client';

import { Button, Label, NativeSelect, NativeSelectOption } from '@workspace/ui';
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
  /** Where tenant pages live: a tenant's page is basePath/slug, such as /t/north. */
  readonly basePath: string;
}

/**
 * Moves to another tenant's page. It only navigates: the server resolves the tenant from the URL
 * and checks the membership again (docs/adr/0010), so the choice here grants nothing.
 *
 * The select navigates with a script. Without JavaScript it is not shown (`noscript:`), and the
 * same tenants are plain links inside `<noscript>`, the current one marked (docs/adr/0046).
 */
export function TenantSwitcher({
  tenants,
  current,
  label,
  basePath,
}: TenantSwitcherProps): ReactNode {
  const router = useRouter();
  const id = useId();
  const href = (slug: string): string =>
    `${basePath.replace(/\/$/, '')}/${encodeURIComponent(slug)}`;
  return (
    <>
      <div className="flex flex-col noscript:hidden [&>[data-slot=native-select-wrapper]]:w-full">
        <Label htmlFor={id} className="sr-only">
          {label}
        </Label>
        <NativeSelect
          id={id}
          size="sm"
          className="w-full"
          value={current}
          onChange={(event) => {
            const slug = event.target.value;
            if (slug !== current && tenants.some((tenant) => tenant.slug === slug)) {
              router.push(href(slug));
            }
          }}
        >
          {tenants.map((tenant) => (
            <NativeSelectOption key={tenant.slug} value={tenant.slug}>
              {tenant.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      <noscript>
        <nav aria-label={label} className="flex flex-wrap items-center gap-2">
          {tenants.map((tenant) => (
            <Button
              key={tenant.slug}
              asChild
              variant={tenant.slug === current ? 'secondary' : 'link'}
              size="sm"
            >
              <a
                href={href(tenant.slug)}
                aria-current={tenant.slug === current ? 'page' : undefined}
              >
                {tenant.name}
              </a>
            </Button>
          ))}
        </nav>
      </noscript>
    </>
  );
}
