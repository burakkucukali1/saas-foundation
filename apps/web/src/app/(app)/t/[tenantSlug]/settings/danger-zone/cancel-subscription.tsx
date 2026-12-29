'use client';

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
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { useRenewal } from '../../use-renewal.ts';

/** Ends the subscription at the end of its period, once the viewer confirmed it. */
export function CancelSubscription({
  tenantSlug,
  tenantName,
}: {
  readonly tenantSlug: string;
  readonly tenantName: string;
}): ReactNode {
  const t = useTranslations('settings.danger.subscription');
  const renewal = useRenewal(tenantSlug);
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="destructive" disabled={renewal.isPending}>
          {renewal.isPending ? t('submitting') : t('submit')}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('confirmTitle')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('confirmBody', { tenant: tenantName })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('keep')}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              renewal.mutate(true);
            }}
          >
            {t('confirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
