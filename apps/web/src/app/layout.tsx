import './globals.css';
import { QueryProvider } from '@workspace/web-core/query-provider';
import type { Metadata } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('app');
  return { title: t('title') };
}

export default async function RootLayout({
  children,
}: {
  readonly children: ReactNode;
}): Promise<ReactNode> {
  const locale = await getLocale();
  return (
    <html lang={locale}>
      <body className="min-h-screen bg-background font-sans text-base text-foreground">
        <NextIntlClientProvider>
          <QueryProvider>
            <div className="mx-auto flex max-w-lg flex-col gap-6 p-8">{children}</div>
          </QueryProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
