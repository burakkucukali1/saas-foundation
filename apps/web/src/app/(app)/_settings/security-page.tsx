import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@workspace/ui';
import { KeyRound } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { myProfile } from '../../../server/account-data.ts';
import { reportFailure } from '../../../server/tenant-data.ts';
import { PasswordResetButton } from './password-reset-button.tsx';
import { SettingsPage } from './settings-frame.tsx';
import { TwoFactorCard } from './two-factor-card.tsx';

/** The security section, the same from a tenant's settings and from the account's. */
export async function SecuritySettings(): Promise<ReactNode> {
  const t = await getTranslations('settings.password');
  const profile = await myProfile().catch(async (error: unknown) => {
    await reportFailure('profile failed', error);
    return undefined;
  });
  const email = profile?.emailVerified === true ? profile.email : undefined;
  return (
    <SettingsPage section="security">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <KeyRound aria-hidden="true" className="size-4" />
            {t('title')}
          </CardTitle>
          <CardDescription>{t('description')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col items-start gap-4">
          {profile === undefined ? (
            <Alert variant="destructive">{t('loadFailed')}</Alert>
          ) : (
            <>
              <p className="text-sm break-words">
                {email === undefined ? t('noVerifiedEmail') : t('goesTo', { email })}
              </p>
              <PasswordResetButton email={email} />
            </>
          )}
        </CardContent>
      </Card>
      <TwoFactorCard />
    </SettingsPage>
  );
}
