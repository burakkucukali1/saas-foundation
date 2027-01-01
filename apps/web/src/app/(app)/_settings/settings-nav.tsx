'use client';

import { Button, cn } from '@workspace/ui';
import {
  LoaderCircle,
  ShieldCheck,
  SlidersHorizontal,
  TriangleAlert,
  UserRound,
  type LucideIcon,
} from 'lucide-react';
import Link, { useLinkStatus } from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import {
  SETTINGS_SECTIONS,
  settingsHref,
  settingsSectionOf,
  type SettingsScope,
  type SettingsSection,
} from '../../../lib/settings.ts';

const ICONS: Readonly<Record<SettingsSection, LucideIcon>> = {
  general: SlidersHorizontal,
  profile: UserRound,
  security: ShieldCheck,
  'danger-zone': TriangleAlert,
};

/**
 * Turns while the page the link leads to is loading. A loading page of the route would be simpler,
 * but it streams the content in with a script, and without JavaScript it would never appear
 * (docs/adr/0046).
 */
function Pending(): ReactNode {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return <LoaderCircle aria-hidden="true" className="ml-auto motion-safe:animate-spin" />;
}

/** The settings' own sidebar (docs/adr/0050): two columns on a phone, a list beside the page from `md`. */
export function SettingsNav(scope: SettingsScope): ReactNode {
  const t = useTranslations('settings');
  const shown = settingsSectionOf(usePathname());
  return (
    <nav aria-label={t('navigation')} className="md:w-48 md:shrink-0">
      <ul className="grid grid-cols-2 gap-1 md:grid-cols-1">
        {SETTINGS_SECTIONS.map((section) => {
          const Icon = ICONS[section];
          const current = section === shown;
          const danger = section === 'danger-zone';
          return (
            <li key={section}>
              <Button
                asChild
                variant="ghost"
                className={cn(
                  'w-full justify-start rounded-l-none border-l-2 border-transparent',
                  danger && 'text-destructive hover:text-destructive',
                  current && 'bg-accent font-semibold',
                  current && (danger ? 'border-destructive' : 'border-primary'),
                )}
              >
                <Link
                  href={settingsHref(scope, section)}
                  aria-current={current ? 'page' : undefined}
                >
                  <Icon aria-hidden="true" />
                  {t(`sections.${section}`)}
                  <Pending />
                </Link>
              </Button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
