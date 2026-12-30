'use client';

import { useMutation } from '@tanstack/react-query';
import { Button } from '@workspace/ui';
import { ApiError, apiPath, createApiClient } from '@workspace/web-core';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { emailLocaleOf } from '../../../../../../lib/notification.ts';
import {
  emailSubscriptionSchema,
  type EmailSubscription,
} from '../../../../../../lib/tenant-schemas.ts';
import { useToasts } from '../../../../../_shell/use-toasts.ts';

// The user's choice to get the tenant's notifications by email, changed through the
// backend-for-frontend (/api/tenants/.../email-subscription). The browser sends the language only:
// the address is the verified one of the user's account (docs/adr/0021).

function bff(): ReturnType<typeof createApiClient> {
  return createApiClient({ baseUrl: window.location.origin });
}

export function EmailSubscriptionSwitch({
  tenantSlug,
  initial,
}: {
  readonly tenantSlug: string;
  readonly initial: EmailSubscription;
}): ReactNode {
  const t = useTranslations('tenant.notifications.email');
  const toasts = useToasts();
  const locale = emailLocaleOf(useLocale());
  const [subscription, setSubscription] = useState(initial);
  const path = apiPath`/api/tenants/${tenantSlug}/email-subscription`;

  const change = useMutation({
    mutationFn: async (subscribe: boolean): Promise<EmailSubscription> => {
      if (!subscribe) {
        await bff().request('DELETE', path);
        return { subscribed: false };
      }
      const answer = await bff().request('PUT', path, {
        body: { locale },
        schema: emailSubscriptionSchema,
      });
      if (answer === undefined) throw new ApiError(502);
      return answer;
    },
    onSuccess: (answer) => {
      setSubscription(answer);
      toasts.success(answer.subscribed ? t('started') : t('stopped'));
    },
    onError: (error) => {
      toasts.failure(error, t('failed'), { invalid: t('noVerifiedEmail') });
    },
  });

  return (
    <section className="flex flex-col gap-2" data-testid="email-subscription">
      <p className="text-sm" data-subscribed={String(subscription.subscribed)}>
        {subscription.subscribed && subscription.address !== undefined
          ? t('on', { address: subscription.address })
          : t('off')}
      </p>
      <div>
        <Button
          variant={subscription.subscribed ? 'outline' : 'default'}
          disabled={change.isPending}
          onClick={() => {
            change.mutate(!subscription.subscribed);
          }}
        >
          {subscription.subscribed ? t('stop') : t('start')}
        </Button>
      </div>
    </section>
  );
}
