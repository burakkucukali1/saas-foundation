'use client';

import { useQuery } from '@tanstack/react-query';
import { SidebarMenuButton } from '@workspace/ui';
import { apiPath, createApiClient } from '@workspace/web-core';
import { Sparkles } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { tabCheckoutReturn } from '../../lib/checkout-return.ts';
import { billingHref } from '../../lib/navigation.ts';
import { upgradeSchema } from '../../lib/tenant-schemas.ts';

/** How long an answer is kept. */
const FRESH_MS = 5 * 60_000;
/**
 * Back from the payment page, the offer is asked for again until it is gone: the subscription follows
 * by the provider's webhook (lib/checkout-return.ts).
 */
const AFTER_CHECKOUT_MS = 3_000;

/**
 * "Upgrade plan" (docs/adr/0051): only for a tenant that can buy a plan now, and a viewer who may see
 * that. Asked from the browser, because the sidebar stays while the tenant changes. Until there is an
 * answer, and without one, nothing shows: it is an offer, not a status.
 */
export function UpgradeLink({ tenantSlug }: { readonly tenantSlug: string }): ReactNode {
  const t = useTranslations('layout.upgrade');
  const { data } = useQuery({
    queryKey: ['upgrade', tenantSlug],
    queryFn: () =>
      createApiClient({ baseUrl: window.location.origin }).get(
        apiPath`/api/tenants/${tenantSlug}/billing/upgrade`,
        upgradeSchema,
      ),
    staleTime: FRESH_MS,
    refetchInterval: ({ state }) =>
      tabCheckoutReturn.isRecent(tenantSlug) && state.data?.available === true
        ? AFTER_CHECKOUT_MS
        : false,
    retry: false,
  });
  if (data?.available !== true) return null;
  return (
    <SidebarMenuButton
      asChild
      size="lg"
      tooltip={t('title')}
      className="rounded-l-md border border-primary/40 text-primary hover:text-primary rail:h-9"
    >
      <Link href={billingHref(tenantSlug)} data-testid="upgrade">
        <Sparkles aria-hidden="true" />
        <span>
          <span className="block font-medium">{t('title')}</span>
          <span className="block text-xs text-muted-foreground">{t('text')}</span>
        </span>
      </Link>
    </SidebarMenuButton>
  );
}
