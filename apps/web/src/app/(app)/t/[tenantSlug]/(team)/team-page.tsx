import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { PageHeader } from '../../../../_shell/page-header.tsx';

/** One of the pages: its name as in the sidebar, what it is for, and its cards. */
export async function TeamPage({
  page,
  children,
}: {
  readonly page: 'members' | 'roles' | 'activity';
  readonly children: ReactNode;
}): Promise<ReactNode> {
  const [t, tenant] = await Promise.all([getTranslations('layout'), getTranslations('tenant')]);
  return (
    <main className="flex flex-col gap-6">
      <PageHeader title={t(page)} description={tenant(`descriptions.${page}`)} />
      {children}
    </main>
  );
}
