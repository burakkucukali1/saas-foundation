import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';

// Also what a tenant page shows to someone who is not a member: it does not tell whether the tenant
// exists.
export default async function NotFound(): Promise<ReactNode> {
  const t = await getTranslations('errors');
  return (
    <main className="flex flex-col gap-4">
      <h1 className="text-xl font-semibold" data-testid="not-found">
        {t('notFoundTitle')}
      </h1>
      <p>{t('notFoundBody')}</p>
      <Link className="text-primary underline underline-offset-4" href="/">
        {t('backHome')}
      </Link>
    </main>
  );
}
