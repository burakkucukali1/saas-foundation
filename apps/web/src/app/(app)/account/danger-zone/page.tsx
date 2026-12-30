import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { NothingDestructive } from '../../_settings/nothing-destructive.tsx';
import { SettingsPage } from '../../_settings/settings-frame.tsx';
import { settingsUser } from '../../_settings/viewer.ts';

// The foundation has no destructive action on an account yet (docs/future-work.md: deleting an
// account). A product that adds one puts it here, behind an AlertDialog.
export default async function AccountDangerZonePage(): Promise<ReactNode> {
  await settingsUser({}, 'danger-zone');
  const t = await getTranslations('settings.danger');
  return (
    <SettingsPage section="danger-zone">
      <NothingDestructive>{t('accountEmpty')}</NothingDestructive>
    </SettingsPage>
  );
}
