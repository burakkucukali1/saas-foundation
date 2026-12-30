import {
  Alert,
  Badge,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@workspace/ui';
import { ShieldCheck } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { FEW_RECOVERY_CODES, type TwoFactorStatus } from '../../../lib/two-factor.ts';
import { twoFactorStatus } from '../../../server/account-data.ts';
import { reportFailure } from '../../../server/tenant-data.ts';
import { TwoFactorActions } from './two-factor-actions.tsx';

/** Two-factor authentication on the security page: its state and what the user can do about it. */
export async function TwoFactorCard(): Promise<ReactNode> {
  const t = await getTranslations('settings.twoFactor');
  const status = await twoFactorStatus().catch(async (error: unknown) => {
    await reportFailure('two-factor status failed', error);
    return undefined;
  });
  return (
    <Card data-testid="two-factor">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck aria-hidden="true" className="size-4" />
          {t('title')}
        </CardTitle>
        <CardDescription>{t('description')}</CardDescription>
        {status === undefined ? null : (
          <CardAction>
            <Badge
              variant={status.enabled ? 'default' : 'secondary'}
              data-testid="two-factor-status"
            >
              {status.enabled ? t('enabled') : t('notEnabled')}
            </Badge>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-4">
        {status === undefined ? (
          <Alert variant="destructive">{t('loadFailed')}</Alert>
        ) : (
          <>
            {status.enabled ? <RecoveryCodesState codes={status.recoveryCodes} /> : null}
            <TwoFactorActions status={status} />
          </>
        )}
      </CardContent>
    </Card>
  );
}

async function RecoveryCodesState({
  codes,
}: {
  readonly codes: TwoFactorStatus['recoveryCodes'];
}): Promise<ReactNode> {
  const t = await getTranslations('settings.twoFactor');
  const remaining = codes?.remaining ?? 0;
  return (
    <section aria-labelledby="recovery-codes" className="flex w-full flex-col gap-2">
      <h3 id="recovery-codes" className="text-sm font-medium">
        {t('codesTitle')}
      </h3>
      <p className="text-sm text-muted-foreground">{t('codesDescription')}</p>
      {codes === undefined ? null : (
        <p className="text-sm" data-testid="recovery-codes-remaining">
          {t('codesRemaining', { remaining, total: codes.total })}
        </p>
      )}
      {remaining > FEW_RECOVERY_CODES ? null : (
        <Alert>{remaining === 0 ? t('codesNone') : t('codesFew')}</Alert>
      )}
    </section>
  );
}
