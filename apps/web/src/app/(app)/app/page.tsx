import {
  Alert,
  Avatar,
  AvatarFallback,
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@workspace/ui';
import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { initialsOf } from '../../../lib/initials.ts';
import { SIGN_IN_HREF } from '../../../lib/navigation.ts';
import { currentUser } from '../../../server/session.ts';
import { myTenants, reportFailure } from '../../../server/tenant-data.ts';
import { PageHeader } from '../../_shell/page-header.tsx';
import { CreateTenantForm } from './create-tenant-form.tsx';

const WORKSPACE =
  '-mx-2 flex items-center gap-3 rounded-md p-2 text-sm font-medium transition-colors outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-3 focus-visible:ring-ring/50';

/** The home page's placeholder cards: no data, only where a product's own content will go. */
const PLACEHOLDERS = ['start', 'team', 'usage'] as const;

// The signed-in app's home (docs/adr/0042): the viewer's tenants, or the form to make one
// (docs/adr/0039). A protected page: the proxy redirects browsers without a session cookie; this
// check is the real one.
export default async function AppHomePage(): Promise<ReactNode> {
  const user = await currentUser();
  if (user === undefined) redirect(SIGN_IN_HREF);
  const t = await getTranslations('home');
  // Without an answer from tenancy the card says so; the rest of the page still works.
  const tenants = await myTenants().catch(async (error: unknown) => {
    await reportFailure('home tenants failed', error);
    return 'failed' as const;
  });
  return (
    <main className="flex flex-col gap-6">
      <PageHeader title={t('welcome')} description={t('lead')} />
      <Card>
        <CardHeader>
          <CardTitle>{t('tenants')}</CardTitle>
        </CardHeader>
        <CardContent>
          {tenants === 'failed' ? (
            <Alert variant="destructive">{t('tenantsFailed')}</Alert>
          ) : tenants.length === 0 ? (
            <div className="flex flex-col gap-4">
              <p className="text-sm text-muted-foreground">{t('noTenants')}</p>
              <CreateTenantForm />
            </div>
          ) : (
            <ul className="flex flex-col gap-1" data-testid="tenant-list">
              {tenants.map((tenant) => (
                <li key={tenant.slug}>
                  <Link className={WORKSPACE} href={`/t/${tenant.slug}`}>
                    <Avatar square aria-hidden="true">
                      <AvatarFallback>{initialsOf(tenant.name)}</AvatarFallback>
                    </Avatar>
                    <span className="min-w-0 wrap-anywhere">{tenant.name}</span>
                    <ChevronRight
                      aria-hidden="true"
                      className="ml-auto size-4 shrink-0 text-muted-foreground"
                    />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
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
