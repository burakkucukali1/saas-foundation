import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { SECTIONS } from './public-header.tsx';

/** The footer of the public pages (docs/adr/0042): placeholder text for a product to replace. */
export async function PublicFooter(): Promise<ReactNode> {
  const [t, layout, app] = await Promise.all([
    getTranslations('landing.footer'),
    getTranslations('layout'),
    getTranslations('app'),
  ]);
  return (
    <footer className="border-t bg-muted px-4 py-6 text-sm text-muted-foreground">
      <div className="mx-auto flex w-full max-w-lg flex-col gap-3 sm:flex-row sm:items-center">
        <p className="mr-auto">{t('note', { product: app('title') })}</p>
        <nav aria-label={t('label')} className="flex gap-4">
          {SECTIONS.map((section) => (
            <a key={section} className="underline underline-offset-4" href={`/#${section}`}>
              {layout(`section.${section}`)}
            </a>
          ))}
        </nav>
      </div>
    </footer>
  );
}
