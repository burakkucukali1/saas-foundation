'use client';

import { Button } from '@workspace/ui';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { APP_HOME } from '../../lib/navigation.ts';
import { settingsBackHref } from '../../lib/settings.ts';

/** The header's way out of the settings (docs/adr/0050); nothing on any other page. */
export function SettingsBackLink(): ReactNode {
  const t = useTranslations('settings');
  const href = settingsBackHref(usePathname(), APP_HOME);
  if (href === undefined) return null;
  return (
    <Button asChild variant="ghost" size="sm">
      <Link href={href}>
        <ArrowLeft aria-hidden="true" />
        <span className="max-sm:sr-only">{t('back')}</span>
      </Link>
    </Button>
  );
}
