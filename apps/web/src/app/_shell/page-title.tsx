'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { pageOf } from '../../lib/navigation.ts';

/**
 * The header's title: the page shown (docs/adr/0051). Plain text, as the page has the heading of its
 * own; nothing on a page the navigation does not know.
 */
export function PageTitle(): ReactNode {
  const t = useTranslations('layout');
  const page = pageOf(usePathname());
  return (
    <p className="min-w-0 truncate text-sm font-semibold" data-testid="page-title">
      {page === undefined ? null : t(page === 'invitation' ? 'pages.invitation' : page)}
    </p>
  );
}
