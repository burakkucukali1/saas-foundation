'use client';

import { useMutation } from '@tanstack/react-query';
import { Alert, Button } from '@workspace/ui';
import { ApiError, createApiClient } from '@workspace/web-core';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

/** Ends the emails once the button is pressed, and says so in place of it. */
export function Unsubscribe({ token }: { readonly token: string }): ReactNode {
  const t = useTranslations('unsubscribe');
  const stop = useMutation({
    mutationFn: () =>
      createApiClient({ baseUrl: window.location.origin }).request(
        'POST',
        `/api/unsubscribe?token=${encodeURIComponent(token)}`,
      ),
  });
  if (stop.isSuccess) return <Alert>{t('done')}</Alert>;
  const refused = stop.error instanceof ApiError && stop.error.status === 422;
  return (
    <div className="flex flex-col items-start gap-3">
      <Button
        disabled={stop.isPending}
        onClick={() => {
          stop.mutate();
        }}
      >
        {stop.isPending ? t('submitting') : t('submit')}
      </Button>
      {stop.isError && <Alert variant="destructive">{t(refused ? 'invalid' : 'failed')}</Alert>}
    </div>
  );
}
