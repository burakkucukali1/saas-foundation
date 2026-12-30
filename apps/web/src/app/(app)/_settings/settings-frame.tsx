import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import type { SettingsScope, SettingsSection } from '../../../lib/settings.ts';
import { SettingsNav } from './settings-nav.tsx';

/** What every settings page stands in: the settings' sidebar, and the page beside it. */
export function SettingsFrame({
  children,
  ...scope
}: SettingsScope & { readonly children: ReactNode }): ReactNode {
  return (
    <div className="flex flex-col gap-6 md:flex-row md:gap-8">
      <SettingsNav {...scope} />
      {children}
    </div>
  );
}

/** One settings page: its name, what it is for, and its cards. */
export async function SettingsPage({
  section,
  children,
}: {
  readonly section: SettingsSection;
  readonly children: ReactNode;
}): Promise<ReactNode> {
  const t = await getTranslations('settings');
  return (
    <main className="flex min-w-0 flex-1 flex-col gap-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">{t(`sections.${section}`)}</h1>
        <p className="text-sm text-muted-foreground">{t(`descriptions.${section}`)}</p>
      </header>
      {children}
    </main>
  );
}
