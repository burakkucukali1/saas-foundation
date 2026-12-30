import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@workspace/ui';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { myProfile } from '../../../server/account-data.ts';
import type { SignedInUser } from '../../../server/session.ts';
import { reportFailure } from '../../../server/tenant-data.ts';
import { ProfileForm } from './profile-form.tsx';
import { SettingsPage } from './settings-frame.tsx';

/** The profile section, the same from a tenant's settings and from the account's. */
export async function ProfileSettings({
  user,
}: {
  readonly user: SignedInUser;
}): Promise<ReactNode> {
  const t = await getTranslations('settings.profile');
  // Without an answer from Keycloak the card says so; what the session knows is still shown.
  const profile = await myProfile().catch(async (error: unknown) => {
    await reportFailure('profile failed', error);
    return undefined;
  });
  return (
    <SettingsPage section="profile">
      <Card>
        <CardHeader>
          <CardTitle>{t('title')}</CardTitle>
          <CardDescription>{t('description')}</CardDescription>
        </CardHeader>
        <CardContent>
          {profile === undefined ? (
            <Alert variant="destructive">{t('loadFailed')}</Alert>
          ) : (
            <ProfileForm profile={profile} />
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t('account')}</CardTitle>
          <CardDescription>{t('accountHint')}</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="flex flex-col gap-3 text-sm">
            <div>
              <dt className="font-medium">{t('username')}</dt>
              <dd data-testid="username">{user.username}</dd>
            </div>
            <div>
              <dt className="font-medium">{t('userId')}</dt>
              <dd>
                <code className="break-all" data-testid="user-id">
                  {user.subject}
                </code>
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>
    </SettingsPage>
  );
}
