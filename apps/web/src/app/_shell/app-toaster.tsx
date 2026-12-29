'use client';

import { Toaster } from '@workspace/ui';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

/** The toasts of every page (docs/adr/0049), in the root layout so they outlive a navigation. */
export function AppToaster(): ReactNode {
  const t = useTranslations('layout.toasts');
  return <Toaster labels={{ region: t('region'), close: t('close') }} />;
}
