'use client';

import { useTranslations } from 'next-intl';

export interface PermissionWords {
  readonly label: string;
  readonly description: string | undefined;
}

/**
 * What people read for a permission and for its area, in their language (docs/adr/0060). A permission
 * this version of the app has no words for, as while it is being replaced, is "another permission":
 * never its code.
 */
export function usePermissionWords(): {
  readonly area: (key: string) => string;
  readonly permission: (key: string) => PermissionWords;
} {
  const t = useTranslations('permissions');
  return {
    area: (key) => (t.has(`areas.${key}`) ? t(`areas.${key}`) : t('otherArea')),
    permission: (key) =>
      t.has(`codes.${key}.label`)
        ? { label: t(`codes.${key}.label`), description: t(`codes.${key}.description`) }
        : { label: t('other'), description: undefined },
  };
}
