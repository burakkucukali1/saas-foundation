import type { ReactNode } from 'react';
import { SecuritySettings } from '../../_settings/security-page.tsx';
import { settingsUser } from '../../_settings/viewer.ts';

export default async function AccountSecurityPage(): Promise<ReactNode> {
  await settingsUser({}, 'security');
  return <SecuritySettings />;
}
