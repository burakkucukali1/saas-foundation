import {
  Card,
  CardContent,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@workspace/ui';
import { FolderKanban } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { projectsHref } from '../../../../../lib/navigation.ts';
import { tenantViewer } from '../viewer.ts';

// Where a product puts its own first area (docs/adr/0051). The foundation has no projects: no data,
// no rules, only the place in the menu and an empty page that says so. A product replaces it.
export default async function ProjectsPage({
  params,
}: {
  readonly params: Promise<{ tenantSlug: string }>;
}): Promise<ReactNode> {
  const { tenantSlug } = await params;
  await tenantViewer(tenantSlug, projectsHref(tenantSlug));
  const t = await getTranslations('projects');
  return (
    <main className="flex flex-col gap-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">{t('description')}</p>
      </header>
      <Card>
        <CardContent>
          <Empty data-testid="projects-empty">
            <EmptyHeader>
              <EmptyMedia>
                <FolderKanban aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>{t('emptyTitle')}</EmptyTitle>
              <EmptyDescription>{t('empty')}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        </CardContent>
      </Card>
    </main>
  );
}
