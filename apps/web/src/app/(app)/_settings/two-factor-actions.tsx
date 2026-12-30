'use client';

import { useMutation } from '@tanstack/react-query';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
} from '@workspace/ui';
import { ApiError, createApiClient } from '@workspace/web-core';
import { useTranslations } from 'next-intl';
import { usePathname, useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { SIGN_IN_AGAIN, twoFactorAddress, type TwoFactorStatus } from '../../../lib/two-factor.ts';
import { useToasts } from '../../_shell/use-toasts.ts';
import { useTwoFactorResult } from './use-two-factor-result.ts';

/** The buttons of the two-factor card. Setting up and new codes happen on Keycloak's pages. */
export function TwoFactorActions({ status }: { readonly status: TwoFactorStatus }): ReactNode {
  const t = useTranslations('settings.twoFactor');
  const pathname = usePathname();
  const [turningOff, setTurningOff] = useState(false);
  useTwoFactorResult(status, () => {
    setTurningOff(true);
  });

  if (!status.enabled) {
    return (
      <Button asChild>
        <a href={twoFactorAddress('setup', pathname)}>{t('setUp')}</a>
      </Button>
    );
  }
  return (
    <div className="flex flex-wrap gap-2">
      <NewRecoveryCodes replaces={status.recoveryCodes !== undefined} />
      {status.signedInRecently ? null : (
        // Signing in comes first; the question is open on the way back.
        <Button variant="outline" asChild>
          <a href={twoFactorAddress('confirm', pathname)}>{t('turnOff')}</a>
        </Button>
      )}
      <TurnOff
        withButton={status.signedInRecently}
        open={turningOff}
        onOpenChange={setTurningOff}
      />
    </div>
  );
}

function NewRecoveryCodes({ replaces }: { readonly replaces: boolean }): ReactNode {
  const t = useTranslations('settings.twoFactor');
  const address = twoFactorAddress('recovery-codes', usePathname());
  if (!replaces) {
    return (
      <Button asChild>
        <a href={address}>{t('createCodes')}</a>
      </Button>
    );
  }
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="outline">{t('renewCodes')}</Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('renewTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{t('renewBody')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('keep')}</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              window.location.assign(address);
            }}
          >
            {t('renewConfirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function TurnOff({
  withButton,
  open,
  onOpenChange,
}: {
  readonly withButton: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  const t = useTranslations('settings.twoFactor');
  const toasts = useToasts();
  const router = useRouter();
  const pathname = usePathname();
  const turnOff = useMutation({
    mutationFn: () =>
      createApiClient({ baseUrl: window.location.origin, timeoutMs: 45_000 }).request(
        'DELETE',
        '/api/account/two-factor',
      ),
    onSuccess: () => {
      toasts.success(t('turnedOff'));
      router.refresh();
    },
    onError: (error) => {
      if (error instanceof ApiError && error.problem?.code === SIGN_IN_AGAIN) {
        // The page was open for longer than a sign-in counts as recent.
        window.location.assign(twoFactorAddress('confirm', pathname));
        return;
      }
      toasts.failure(error, t('turnOffFailed'));
      // Part of it may have happened: the recovery codes go first.
      router.refresh();
    },
  });
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      {withButton ? (
        <AlertDialogTrigger asChild>
          <Button variant="outline" disabled={turnOff.isPending}>
            {turnOff.isPending ? t('turningOff') : t('turnOff')}
          </Button>
        </AlertDialogTrigger>
      ) : null}
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('turnOffTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{t('turnOffBody')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('keep')}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              turnOff.mutate();
            }}
          >
            {t('turnOff')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
