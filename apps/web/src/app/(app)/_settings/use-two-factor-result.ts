'use client';

import { toast } from '@workspace/ui';
import { useTranslations } from 'next-intl';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useEffectEvent } from 'react';
import {
  TWO_FACTOR_RESULT,
  twoFactorResultSchema,
  type TwoFactorResult,
  type TwoFactorStatus,
} from '../../../lib/two-factor.ts';

/** What to say about a visit to Keycloak's pages; nothing for one the state contradicts. */
export function resultMessage(
  result: TwoFactorResult,
  status: TwoFactorStatus,
):
  | { readonly kind: 'success' | 'warning' | 'error' | 'message'; readonly key: ResultKey }
  | undefined {
  const { enabled, recoveryCodes } = status;
  switch (result) {
    case 'set-up':
      return enabled ? { kind: 'success', key: 'setUpDone' } : undefined;
    case 'setup-cancelled':
      // The app was verified and then the page with the codes was left.
      return enabled && recoveryCodes === undefined
        ? { kind: 'warning', key: 'setUpWithoutCodes' }
        : { kind: 'message', key: 'cancelled' };
    case 'codes-renewed':
      return recoveryCodes === undefined ? undefined : { kind: 'success', key: 'codesRenewed' };
    case 'codes-cancelled':
      return { kind: 'message', key: 'cancelled' };
    case 'failed':
      return { kind: 'error', key: 'failed' };
    case 'confirmed':
      return undefined;
  }
}

type ResultKey = 'setUpDone' | 'setUpWithoutCodes' | 'cancelled' | 'codesRenewed' | 'failed';

/**
 * Says once how the visit to Keycloak ended, from the address, and removes it from there so that a
 * reload does not say it again. After a confirming sign-in it calls `onConfirmed` instead.
 */
export function useTwoFactorResult(status: TwoFactorStatus, onConfirmed: () => void): void {
  const t = useTranslations('settings.twoFactor');
  const router = useRouter();
  const pathname = usePathname();
  const value = useSearchParams().get(TWO_FACTOR_RESULT);

  const show = useEffectEvent(() => {
    router.replace(pathname, { scroll: false });
    const result = twoFactorResultSchema.safeParse(value);
    if (!result.success) return;
    if (result.data === 'confirmed' && status.enabled) onConfirmed();
    const message = resultMessage(result.data, status);
    if (message !== undefined) toast[message.kind](t(message.key));
  });

  useEffect(() => {
    if (value === null) return undefined;
    // After this render's effects: the toaster has to be listening by then.
    const timer = setTimeout(() => {
      show();
    }, 0);
    return () => {
      clearTimeout(timer);
    };
  }, [value]);
}
