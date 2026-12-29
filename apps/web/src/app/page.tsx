import {
  Alert,
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@workspace/ui';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { currentUser } from '../server/session.ts';
import { myTenants, reportFailure } from '../server/tenant-data.ts';
import { CreateTenantForm } from './create-tenant-form.tsx';

const LINK = 'text-primary underline underline-offset-4';

/** The home page's placeholder cards: no data, only where a product's own content will go. */
const PLACEHOLDERS = ['start', 'team', 'usage'] as const;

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
  // Without an answer from tenancy the card says so; the rest of the page still works.
  const tenants =
    user === undefined
      ? []
      : await myTenants().catch(async (error: unknown) => {
          await reportFailure('home tenants failed', error);
          return 'failed' as const;
        });
  return (
    <main className="flex flex-col gap-6">
      <h1 className="text-xl font-semibold">{t('welcome')}</h1>
      {login === 'failed' && <Alert variant="destructive">{t('loginFailed')}</Alert>}
      {user === undefined ? (
        <p className="text-muted-foreground">{t('intro')}</p>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>{t('tenants')}</CardTitle>
          </CardHeader>
          <CardContent>
            {tenants === 'failed' ? (
              <Alert variant="destructive">{t('tenantsFailed')}</Alert>
            ) : tenants.length === 0 ? (
              <div className="flex flex-col gap-4">
                <p className="text-muted-foreground">{t('noTenants')}</p>
                <CreateTenantForm />
              </div>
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
      )}
      <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2" data-testid="home-placeholders">
        {PLACEHOLDERS.map((card) => (
          <li key={card}>
            <Card className="h-full">
              <CardHeader>
                <Badge variant="secondary" className="self-start">
                  {t('placeholder')}
                </Badge>
                <CardTitle>{t(`cards.${card}.title`)}</CardTitle>
                <CardDescription>{t(`cards.${card}.body`)}</CardDescription>
              </CardHeader>
            </Card>
          </li>
        ))}
      </ul>
    </main>
  );
}
