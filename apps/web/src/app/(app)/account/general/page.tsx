import type { ReactNode } from 'react';
import { settingsHref } from '../../../../lib/settings.ts';
import { AppearanceCard } from '../../_settings/appearance-card.tsx';
import { SettingsPage } from '../../_settings/settings-frame.tsx';
import { settingsUser } from '../../_settings/viewer.ts';

export default async function AccountGeneralPage(): Promise<ReactNode> {
  await settingsUser({}, 'general');
  return (
    <SettingsPage section="general">
      <AppearanceCard returnTo={settingsHref({}, 'general')} />
    </SettingsPage>
  );
}
