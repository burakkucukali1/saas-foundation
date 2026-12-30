'use client';

import { useMutation } from '@tanstack/react-query';
import { Button } from '@workspace/ui';
import { createApiClient } from '@workspace/web-core';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { emailLocaleOf } from '../../../lib/notification.ts';
import { useToasts } from '../../_shell/use-toasts.ts';

/** Has the email with the link to a new password sent to the user's own address (docs/adr/0050). */
export function PasswordResetButton({
  email,
}: {
  /** The verified address; without one there is nowhere to send it. */
  readonly email: string | undefined;
}): ReactNode {
  const t = useTranslations('settings.password');
  const toasts = useToasts();
  // The email is in the language the user uses the app in.
  const locale = emailLocaleOf(useLocale());
  const send = useMutation({
    mutationFn: () =>
      // Longer than all the backend-for-frontend waits for: the account read and written, the email.
      createApiClient({ baseUrl: window.location.origin, timeoutMs: 60_000 }).request(
        'POST',
        '/api/account/password-reset-emails',
        { body: { locale } },
      ),
    onSuccess: () => {
      toasts.success(t('sent', { email: email ?? '' }));
    },
    onError: (error) => {
      toasts.failure(error, t('failed'), { invalid: t('noVerifiedEmail'), tooMany: t('tooSoon') });
    },
  });
  return (
    <Button
      disabled={email === undefined || send.isPending}
      onClick={() => {
        send.mutate();
      }}
    >
      {send.isPending ? t('sending') : t('submit')}
    </Button>
  );
}
