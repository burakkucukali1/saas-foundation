'use client';

import { ErrorFallback } from '@workspace/web-core/error-fallback';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { useCurrentPath } from '../lib/current-path.ts';

// The error boundary of every page below the root layout; (app)/error.tsx and (public)/error.tsx
// show it inside their frame (docs/adr/0042). It shows no detail of the error: the server logged
// it, under the digest Next.js gives it. Without JavaScript, retrying loads this page again.
export default function PageError({ reset }: { readonly reset: () => void }): ReactNode {
  const t = useTranslations('errors');
  const retryHref = useCurrentPath();
  return (
    <main className="flex flex-col gap-4">
      <ErrorFallback
        title={t('title')}
        retryLabel={t('retry')}
        onRetry={reset}
        retryHref={retryHref}
      />
    </main>
  );
}
