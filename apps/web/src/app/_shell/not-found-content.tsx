import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { PageHeader } from './page-header.tsx';

/**
 * What a page that does not exist says, in either frame (docs/adr/0042). Also what a tenant page
 * shows to someone who is not a member: it does not tell whether the tenant exists.
 */
export async function NotFoundContent({ home }: { readonly home: string }): Promise<ReactNode> {
  const t = await getTranslations('errors');
  return (
    <main className="flex flex-col gap-4">
      <PageHeader title={t('notFoundTitle')} description={t('notFoundBody')} testId="not-found" />
      <Link className="text-sm text-primary underline underline-offset-4" href={home}>
        {t('backHome')}
      </Link>
    </main>
  );
}
