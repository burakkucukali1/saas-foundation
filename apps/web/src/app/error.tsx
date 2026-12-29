'use client';

import { ErrorFallback } from '@workspace/web-core/error-fallback';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { useCurrentPath } from '../lib/current-path.ts';

// The error boundary of every page below the root layout; (app)/error.tsx and (public)/error.tsx
// show it inside their frame (docs/adr/0042). It shows no detail of the error: the server logged
// it, under the digest Next.js gives it. Retrying is Next.js's `retry`, which fetches the page's
// server components again and renders them (`reset` would render the failed result again;
// docs/adr/0047). Without JavaScript, retrying loads this page again.
export default function PageError({ retry }: { readonly retry: () => void }): ReactNode {
  const t = useTranslations('errors');
  const retryHref = useCurrentPath();
  return (
    <main className="flex flex-col gap-4">
      <ErrorFallback
        title={t('title')}
        retryLabel={t('retry')}
        onRetry={retry}
        retryHref={retryHref}
      />
    </main>
  );
}
