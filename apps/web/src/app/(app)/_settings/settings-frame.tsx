import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import type { SettingsScope, SettingsSection } from '../../../lib/settings.ts';
import { PageHeader } from '../../_shell/page-header.tsx';
import { SettingsNav } from './settings-nav.tsx';

/**
 * What every settings page stands in: the settings' sidebar, and the page beside it. The app's frame
 * knows it by its slot and gives it more width.
 */
export function SettingsFrame({
  children,
  ...scope
}: SettingsScope & { readonly children: ReactNode }): ReactNode {
  return (
    <div data-slot="settings" className="flex flex-col gap-6 md:flex-row">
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
      <PageHeader title={t(`sections.${section}`)} description={t(`descriptions.${section}`)} />
      {children}
    </main>
  );
}
