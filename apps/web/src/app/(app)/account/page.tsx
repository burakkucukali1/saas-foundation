import type { ReactNode } from 'react';
import { ProfileSettings } from '../_settings/profile-page.tsx';
import { settingsUser } from '../_settings/viewer.ts';

export default async function AccountPage(): Promise<ReactNode> {
  return <ProfileSettings user={await settingsUser({}, 'profile')} />;
}
