'use client';

import { toast } from '@workspace/ui';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import { failureReason, isLimit, type FailureReason } from '../../lib/failure.ts';

// The one way this app shows a toast (docs/adr/0049). Results of actions are toasts; what is wrong
// with a field stays next to the field, and a panel that could not load says so in its place.

export interface Toasts {
  success(message: string): void;
  /**
   * An action that failed: `what` did not happen, and why, from the error's code or status. A reason
   * the feature explains better itself, such as "the last owner stays", goes into `own` and is shown
   * alone. A limit is a warning, anything else an error.
   */
  failure(error: unknown, what: string, own?: Partial<Record<FailureReason, string>>): void;
}

export function useToasts(): Toasts {
  const t = useTranslations('errors');
  return useMemo(
    () => ({
      success: (message) => {
        toast.success(message);
      },
      failure: (error, what, own = {}) => {
        const reason = failureReason(error);
        const message = own[reason] ?? t('because', { what, reason: t(`reasons.${reason}`) });
        if (isLimit(reason)) toast.warning(message);
        else toast.error(message);
      },
    }),
    [t],
  );
}
