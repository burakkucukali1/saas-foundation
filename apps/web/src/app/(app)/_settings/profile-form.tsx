'use client';

import { useMutation } from '@tanstack/react-query';
import { Button, Input, Label } from '@workspace/ui';
import { ApiError, createApiClient } from '@workspace/web-core';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useId, useState, type ReactNode, type SyntheticEvent } from 'react';
import { failureReason } from '../../../lib/failure.ts';
import {
  FULL_NAME_MAX,
  nameProblem,
  normalizeName,
  profileSchema,
  type Profile,
} from '../../../lib/profile.ts';
import { useToasts } from '../../_shell/use-toasts.ts';

/**
 * The user's full name, saved in Keycloak through the backend-for-frontend, and their email address,
 * which nobody changes here (docs/adr/0050).
 */
export function ProfileForm({ profile }: { readonly profile: Profile }): ReactNode {
  const t = useTranslations('settings.profile');
  const toasts = useToasts();
  const router = useRouter();
  const nameId = useId();
  const nameProblemId = useId();
  const emailId = useId();
  const emailHintId = useId();
  const [saved, setSaved] = useState(profile.name);
  const [name, setName] = useState(profile.name);
  const changed = normalizeName(name) !== saved;
  const wrong = changed ? nameProblem(name) : undefined;

  const save = useMutation({
    mutationFn: async (): Promise<Profile> => {
      const answer = await createApiClient({ baseUrl: window.location.origin }).request(
        'PUT',
        '/api/account/profile',
        { body: { name: normalizeName(name) }, schema: profileSchema },
      );
      if (answer === undefined) throw new ApiError(502);
      return answer;
    },
    onSuccess: (answer) => {
      setSaved(answer.name);
      setName(answer.name);
      toasts.success(t('saved'));
      router.refresh();
    },
    onError: (error) => {
      // What is wrong with the name stays with its field.
      if (failureReason(error) !== 'invalid') toasts.failure(error, t('failed'));
    },
  });
  const refused = save.isError && failureReason(save.error) === 'invalid';
  const problem = refused ? 'characters' : wrong;

  function submit(event: SyntheticEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (changed && wrong === undefined && !save.isPending) save.mutate();
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="profile-form">
      <div className="flex flex-col gap-1">
        <Label htmlFor={nameId}>{t('name')}</Label>
        <Input
          id={nameId}
          name="name"
          value={name}
          required
          autoComplete="name"
          readOnly={save.isPending}
          aria-invalid={problem !== undefined}
          aria-describedby={problem === undefined ? undefined : nameProblemId}
          onChange={(event) => {
            if (save.isError) save.reset();
            setName(event.target.value);
          }}
        />
        {problem !== undefined && (
          <p id={nameProblemId} role="alert" className="text-sm text-destructive">
            {t(`problems.${problem}`, { max: FULL_NAME_MAX })}
          </p>
        )}
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor={emailId}>{t('email')}</Label>
        <Input
          id={emailId}
          type="email"
          value={profile.email ?? ''}
          readOnly
          className="bg-muted text-muted-foreground"
          aria-describedby={emailHintId}
        />
        <p id={emailHintId} className="text-sm text-muted-foreground">
          {t(profile.email === undefined ? 'noEmail' : 'emailHint')}
        </p>
      </div>
      <div>
        <Button type="submit" disabled={!changed || problem !== undefined || save.isPending}>
          {save.isPending ? t('saving') : t('save')}
        </Button>
      </div>
    </form>
  );
}
