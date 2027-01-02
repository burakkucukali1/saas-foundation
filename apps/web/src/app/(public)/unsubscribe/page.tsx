import type { Metadata } from 'next';
import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@workspace/ui';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { unsubscribeTokenSchema } from '../../../lib/unsubscribe.ts';
import { Unsubscribe } from './unsubscribe.tsx';

// The page a notification email's link opens: /unsubscribe?token=... (docs/adr/0069). No sign-in. It
// changes nothing by itself: a mail scanner that opens the link must not end the emails.

// The link's token must not leave this site in a Referer header (docs/adr/0045 says why not
// `no-referrer`), and a search engine has nothing to find here.
export const metadata: Metadata = { referrer: 'same-origin', robots: { index: false } };

export default async function UnsubscribePage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<ReactNode> {
  const [{ token }, t] = await Promise.all([searchParams, getTranslations('unsubscribe')]);
  const valid = unsubscribeTokenSchema.safeParse(token);
  return (
    <main className="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h1>{t('title')}</h1>
          </CardTitle>
          <CardDescription>{t('description')}</CardDescription>
        </CardHeader>
        <CardContent>
          {valid.success ? (
            <Unsubscribe token={valid.data} />
          ) : (
            <Alert variant="destructive">{t('invalid')}</Alert>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
