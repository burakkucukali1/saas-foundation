'use client';

import { useMutation } from '@tanstack/react-query';
import { Alert, Button, Input, Label } from '@workspace/ui';
import { createApiClient } from '@workspace/web-core';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useId, useState, type ReactNode, type SyntheticEvent } from 'react';
import { failureReason } from '../../../lib/failure.ts';
import { emailLocaleOf } from '../../../lib/notification.ts';
import { newTenantSchema, tenantSchema } from '../../../lib/tenant-schemas.ts';
import { useToasts } from '../../_shell/use-toasts.ts';

// A user without a tenant makes one for themselves (docs/adr/0039), through the backend-for-
// frontend, which adds the user's token on the server; then the tenant opens. Whether they may is
// the tenancy service's decision: this form only refuses what the service would refuse anyway.

export function CreateTenantForm(): ReactNode {
  const t = useTranslations('home.create');
  const reasons = useTranslations('errors.reasons');
  const toasts = useToasts();
  const router = useRouter();
  // The welcome email is in the language the user uses the app in.
  const locale = emailLocaleOf(useLocale());
  const titleId = useId();
  const nameId = useId();
  const slugId = useId();
  const slugHintId = useId();
  const slugProblemId = useId();
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const request = { slug: slug.trim(), name: name.trim(), locale };
  const ready = newTenantSchema.safeParse(request).success;

  const create = useMutation({
    mutationFn: () =>
      createApiClient({ baseUrl: window.location.origin, timeoutMs: 60_000 }).request(
        'POST',
        '/api/tenants',
        { body: request, schema: tenantSchema },
      ),
    onSuccess: (tenant) => {
      if (tenant === undefined) return;
      toasts.success(t('created', { name: tenant.name }));
      router.push(`/t/${encodeURIComponent(tenant.slug)}`);
      // The frame stays on a navigation: its list of tenants has to be read again (docs/adr/0051).
      router.refresh();
    },
    onError: (error) => {
      // What is wrong with the values stays with the form.
      if (['slugTaken', 'invalid'].includes(failureReason(error))) return;
      toasts.failure(error, t('failed'), { denied: t('unverified') });
    },
  });
  const problem = create.isError ? failureReason(create.error) : undefined;
  const slugTaken = problem === 'slugTaken';

  function submit(event: SyntheticEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (ready) create.mutate();
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={submit}
      noValidate
      aria-labelledby={titleId}
      data-testid="create-tenant"
    >
      <h2 id={titleId} className="text-sm font-medium">
        {t('title')}
      </h2>
      <div className="flex flex-col gap-1">
        <Label htmlFor={nameId}>{t('name')}</Label>
        <Input
          id={nameId}
          name="name"
          value={name}
          required
          maxLength={200}
          autoComplete="organization"
          onChange={(event) => {
            if (create.isError) create.reset();
            setName(event.target.value);
          }}
        />
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor={slugId}>{t('slug')}</Label>
        <Input
          id={slugId}
          name="slug"
          value={slug}
          required
          maxLength={63}
          autoComplete="off"
          spellCheck={false}
          aria-describedby={slugTaken ? `${slugHintId} ${slugProblemId}` : slugHintId}
          aria-invalid={slugTaken}
          onChange={(event) => {
            if (create.isError) create.reset();
            setSlug(event.target.value);
          }}
        />
        <p id={slugHintId} className="text-sm text-muted-foreground">
          {t('slugHint')}
        </p>
        {slugTaken && (
          <p id={slugProblemId} role="alert" className="text-sm text-destructive">
            {reasons('slugTaken')}
          </p>
        )}
      </div>
      <div>
        <Button type="submit" disabled={create.isPending || create.isSuccess || !ready}>
          {create.isPending ? t('submitting') : t('submit')}
        </Button>
      </div>
      {problem === 'invalid' && <Alert variant="destructive">{t('invalid')}</Alert>}
    </form>
  );
}
