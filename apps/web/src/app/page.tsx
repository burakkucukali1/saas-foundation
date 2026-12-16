import { Alert, Card, CardContent, CardHeader, CardTitle } from '@workspace/ui';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { currentUser } from '../server/session.ts';
import { myTenants } from '../server/tenant-data.ts';

const LINK = 'text-primary underline underline-offset-4';

export default async function HomePage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<ReactNode> {
  const [user, t, { login }] = await Promise.all([
    currentUser(),
    getTranslations('home'),
    searchParams,
  ]);
  const tenants = user === undefined ? [] : await myTenants();
  return (
    <main className="flex flex-col gap-6">
      <h1 className="text-xl font-semibold">{(await getTranslations('app'))('title')}</h1>
      {login === 'failed' && <Alert variant="danger">{t('loginFailed')}</Alert>}
      {user === undefined ? (
        <a className={LINK} href="/auth/login?returnTo=/">
          {t('signIn')}
        </a>
      ) : (
        <>
          <p>
            {t('signedInAs', { username: user.username })}{' '}
            <Link className={LINK} href="/account">
              {t('account')}
            </Link>
          </p>
          <Card>
            <CardHeader>
              <CardTitle>{t('tenants')}</CardTitle>
            </CardHeader>
            <CardContent>
              {tenants.length === 0 ? (
                <p className="text-muted-foreground">{t('noTenants')}</p>
              ) : (
                <ul className="flex flex-col gap-2" data-testid="tenant-list">
                  {tenants.map((tenant) => (
                    <li key={tenant.slug}>
                      <Link className={LINK} href={`/t/${tenant.slug}`}>
                        {tenant.name}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </main>
  );
}
