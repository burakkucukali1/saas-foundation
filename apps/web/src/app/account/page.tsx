import { Button } from '@workspace/ui';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { currentUser } from '../../server/session.ts';

// A protected page: the proxy redirects browsers without a session cookie; this check is the real one.
export default async function AccountPage(): Promise<ReactNode> {
  const user = await currentUser();
  if (user === undefined) redirect('/auth/login?returnTo=/account');
  const t = await getTranslations('account');
  return (
    <main className="flex flex-col gap-4">
      <h1 className="text-xl font-semibold">{t('title')}</h1>
      <p>
        {t('signedInAs')} <strong data-testid="username">{user.username}</strong>.
      </p>
      <section className="flex flex-col gap-1" aria-labelledby="user-id">
        <h2 id="user-id" className="text-sm font-medium">
          {t('userId')}
        </h2>
        <code className="text-sm" data-testid="user-id">
          {user.subject}
        </code>
        <p className="text-sm text-muted-foreground">{t('userIdHint')}</p>
      </section>
      <form method="post" action="/auth/logout">
        <Button type="submit" variant="secondary">
          {t('signOut')}
        </Button>
      </form>
    </main>
  );
}
