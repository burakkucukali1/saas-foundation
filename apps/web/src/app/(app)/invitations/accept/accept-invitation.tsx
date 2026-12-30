'use client';

import { useMutation } from '@tanstack/react-query';
import { Alert, Button } from '@workspace/ui';
import { ApiError, createApiClient } from '@workspace/web-core';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { invitationRefusal } from '../../../../lib/invitation.ts';
import { tenantSchema } from '../../../../lib/tenant-schemas.ts';
import { useToasts } from '../../../_shell/use-toasts.ts';

// Accepts the invitation through the backend-for-frontend, which adds the user's token on the
// server, then opens the tenant the user now belongs to.

export function AcceptInvitation({ token }: { readonly token: string }): ReactNode {
  const t = useTranslations('invitation');
  const toasts = useToasts();
  const router = useRouter();
  const accept = useMutation({
    mutationFn: () =>
      createApiClient({ baseUrl: window.location.origin }).request(
        'POST',
        '/api/invitations/accept',
        { body: { token }, schema: tenantSchema },
      ),
    onSuccess: (tenant) => {
      if (tenant === undefined) return;
      toasts.success(t('accepted', { name: tenant.name }));
      router.push(`/t/${encodeURIComponent(tenant.slug)}`);
      // The frame stays on a navigation: its list of tenants has to be read again (docs/adr/0051).
      router.refresh();
    },
  });
  const status = accept.error instanceof ApiError ? accept.error.status : undefined;
  return (
    <div className="flex flex-col gap-3">
      <div>
        <Button
          disabled={accept.isPending || accept.isSuccess}
          onClick={() => {
            accept.mutate();
          }}
        >
          {accept.isPending ? t('submitting') : t('submit')}
        </Button>
      </div>
      {/* The page is about this one link, so what is wrong with it stays on the page. */}
      {accept.isError && <Alert variant="destructive">{t(invitationRefusal(status))}</Alert>}
    </div>
  );
}
