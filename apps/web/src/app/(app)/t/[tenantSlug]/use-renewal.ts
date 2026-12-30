'use client';

import { useMutation, type UseMutationResult } from '@tanstack/react-query';
import { apiPath, createApiClient } from '@workspace/web-core';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useToasts } from '../../../_shell/use-toasts.ts';

/**
 * Ends the subscription at the end of its period (true), or keeps it renewing (false), through the
 * backend-for-frontend: the danger zone ends it, the billing panel keeps it (docs/adr/0050).
 */
export function useRenewal(tenantSlug: string): UseMutationResult<void, Error, boolean> {
  const t = useTranslations('tenant.billing');
  const toasts = useToasts();
  const router = useRouter();
  return useMutation({
    mutationFn: async (cancelAtPeriodEnd: boolean): Promise<void> => {
      await createApiClient({ baseUrl: window.location.origin }).request(
        'PUT',
        apiPath`/api/tenants/${tenantSlug}/billing/subscription`,
        { body: { cancelAtPeriodEnd } },
      );
    },
    // The page reads the subscription again on the server.
    onSuccess: (_answer, cancelAtPeriodEnd) => {
      toasts.success(cancelAtPeriodEnd ? t('ended') : t('resumed'));
      router.refresh();
    },
    onError: (error) => {
      toasts.failure(error, t('renewalFailed'), { conflict: t('conflict') });
    },
  });
}
