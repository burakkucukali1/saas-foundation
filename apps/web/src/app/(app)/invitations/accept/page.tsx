import type { Metadata } from 'next';
import { Alert, Card, CardContent } from '@workspace/ui';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { acceptInvitationSchema } from '../../../../lib/tenant-schemas.ts';
import { currentUser } from '../../../../server/session.ts';
import { PageHeader } from '../../../_shell/page-header.tsx';
import { AcceptInvitation } from './accept-invitation.tsx';

// The page an invitation's link opens: /invitations/accept?token=... (docs/adr/0035). It needs a
// session; without one it sends the user to login and back here, token and all (the proxy would drop
// the query, so this page is not among its protected paths). Accepting is a button, not the visit:
// a mail scanner that opens the link uses nothing up.

// The link's token must not leave this site in a Referer header. `same-origin`, not `no-referrer`:
// under `no-referrer` a form on this page (the language switch) posts with `Origin: null`, which
// the same-origin check refuses (docs/adr/0045).
export const metadata: Metadata = { referrer: 'same-origin' };

export default async function AcceptInvitationPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<ReactNode> {
  const { token } = await searchParams;
  const valid = acceptInvitationSchema.safeParse({ token });
  const t = await getTranslations('invitation');
  if (!valid.success) {
    return (
      <main className="flex flex-col gap-6">
        <PageHeader title={t('title')} />
        <Alert variant="destructive">{t('missing')}</Alert>
      </main>
    );
  }
  const user = await currentUser();
  if (user === undefined) {
    const back = `/invitations/accept?token=${encodeURIComponent(valid.data.token)}`;
    redirect(`/auth/login?returnTo=${encodeURIComponent(back)}`);
  }
  return (
    <main className="flex flex-col gap-6">
      <PageHeader title={t('title')} />
      <Card>
        <CardContent className="flex flex-col gap-4">
          <p className="text-sm">{t('description')}</p>
          <AcceptInvitation token={valid.data.token} />
        </CardContent>
      </Card>
    </main>
  );
}
