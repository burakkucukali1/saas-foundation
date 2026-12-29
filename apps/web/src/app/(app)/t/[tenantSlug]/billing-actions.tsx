'use client';

import { useMutation } from '@tanstack/react-query';
import { Alert, Button } from '@workspace/ui';
import { ApiError, apiPath, createApiClient } from '@workspace/web-core';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { hostedPageSchema, type HostedPageRequest } from '../../../../lib/tenant-schemas.ts';

// The billing panel's buttons, through the backend-for-frontend (/api/tenants/.../billing). Buying
// and managing go to the payment provider's hosted pages: the browser leaves for the page the
// billing service names, and the provider sends it back to the tenant's page (docs/adr/0037).

function bff(): ReturnType<typeof createApiClient> {
  return createApiClient({ baseUrl: window.location.origin });
}

export function BillingActions({
  tenantSlug,
  buyable,
  current,
}: {
  readonly tenantSlug: string;
  readonly buyable: readonly { readonly key: string; readonly name: string }[];
  /** The running subscription, if any. */
  readonly current: { readonly cancelAtPeriodEnd: boolean } | undefined;
}): ReactNode {
  const t = useTranslations('tenant.billing');
  const router = useRouter();

  const leave = useMutation({
    mutationFn: async (request: HostedPageRequest): Promise<void> => {
      const page = await bff().request(
        'POST',
        apiPath`/api/tenants/${tenantSlug}/billing/hosted-pages`,
        { body: request, schema: hostedPageSchema },
      );
      if (page === undefined) throw new ApiError(502);
      window.location.assign(page.url);
    },
  });

  const renewal = useMutation({
    mutationFn: async (cancelAtPeriodEnd: boolean): Promise<void> => {
      await bff().request('PUT', apiPath`/api/tenants/${tenantSlug}/billing/subscription`, {
        body: { cancelAtPeriodEnd },
      });
    },
    // The page reads the subscription again on the server.
    onSuccess: () => {
      router.refresh();
    },
  });

  const busy = leave.isPending || renewal.isPending;
  const failed = leave.isError ? leave.error : renewal.isError ? renewal.error : undefined;
  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {buyable.map((plan) => (
          <Button
            key={plan.key}
            disabled={busy}
            onClick={() => {
              leave.mutate({ page: 'checkout', plan: plan.key });
            }}
          >
            {t('buy', { plan: plan.name })}
          </Button>
        ))}
        {current !== undefined && (
          <>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                renewal.mutate(!current.cancelAtPeriodEnd);
              }}
            >
              {current.cancelAtPeriodEnd ? t('resume') : t('cancel')}
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                leave.mutate({ page: 'portal' });
              }}
            >
              {t('portal')}
            </Button>
          </>
        )}
      </div>
      {failed !== undefined && (
        <Alert variant="destructive">
          {failed instanceof ApiError && failed.status === 409 ? t('conflict') : t('failed')}
        </Alert>
      )}
    </section>
  );
}
