import { readFileSync } from 'node:fs';
import path from 'node:path';
import { toast } from '@workspace/ui';
import { ApiError } from '@workspace/web-core';
import { NextIntlClientProvider, type AbstractIntlMessages } from 'next-intl';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useToasts, type Toasts } from '../src/app/_shell/use-toasts.ts';
import type { Locale } from '../src/i18n/locales.ts';

// The one helper behind every toast (docs/adr/0049), with the real messages of two languages; the
// others have the same keys (messages.test.ts).

function toastsIn(locale: Locale): Toasts {
  const messages = JSON.parse(
    readFileSync(path.join(import.meta.dirname, '..', 'messages', `${locale}.json`), 'utf8'),
  ) as AbstractIntlMessages;
  const got: Toasts[] = [];
  function Probe(): ReactNode {
    got.push(useToasts());
    return null;
  }
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
      <Probe />
    </NextIntlClientProvider>,
  );
  const [toasts] = got;
  if (toasts === undefined) throw new Error('the probe did not render');
  return toasts;
}

function spies() {
  return {
    success: vi.spyOn(toast, 'success').mockReturnValue('id'),
    warning: vi.spyOn(toast, 'warning').mockReturnValue('id'),
    error: vi.spyOn(toast, 'error').mockReturnValue('id'),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

const coded = (code: string): ApiError => new ApiError(409, { code });

describe('the toast of a failed action', () => {
  it.each<[unknown, 'error' | 'warning', string, string]>([
    [new ApiError(401), 'error', 'You are signed out.', 'Sie sind abgemeldet.'],
    [new ApiError(403), 'error', 'Your role does not allow it.', 'Ihre Rolle erlaubt es nicht.'],
    [new ApiError(404), 'error', 'It no longer exists.', 'Das Ziel gibt es nicht mehr.'],
    [new ApiError(409), 'error', 'It was changed meanwhile.', 'Es gab inzwischen eine Änderung.'],
    [new ApiError(422), 'error', 'The values were not accepted.', 'wurden nicht akzeptiert.'],
    [new ApiError(429), 'error', 'Too many requests.', 'Zu viele Anfragen.'],
    [new ApiError(502), 'error', 'A service did not answer.', 'Ein Dienst hat nicht geantwortet.'],
    [new TypeError('x'), 'error', 'There is no connection.', 'Es besteht keine Verbindung.'],
    [coded('last-owner'), 'error', 'keep at least one owner.', 'einen Eigentümer behalten.'],
    [
      coded('has-tenant'),
      'error',
      'a member of a workspace already.',
      'Mitglied eines Arbeitsbereichs.',
    ],
    [coded('plan-limit'), 'warning', 'The plan’s limit is reached.', 'Grenze des Tarifs'],
    [coded('daily-limit'), 'warning', 'The limit for today is reached.', 'Grenze für heute'],
  ])('%s: a toast of the kind %s that says what failed, and why', (error, kind, en, de) => {
    const spied = spies();
    toastsIn('en').failure(error, 'Not saved.');
    expect(spied[kind]).toHaveBeenLastCalledWith(expect.stringMatching(/^Not saved\. /));
    expect(spied[kind]).toHaveBeenLastCalledWith(expect.stringContaining(en));
    toastsIn('de').failure(error, 'Nicht gespeichert.');
    expect(spied[kind]).toHaveBeenLastCalledWith(expect.stringMatching(/^Nicht gespeichert\. /));
    expect(spied[kind]).toHaveBeenLastCalledWith(expect.stringContaining(de));
    expect(spied[kind === 'error' ? 'warning' : 'error']).not.toHaveBeenCalled();
    expect(spied.success).not.toHaveBeenCalled();
  });

  it('says it in Turkish too', () => {
    const { error } = spies();
    toastsIn('tr').failure(new ApiError(403), 'Kaydedilmedi.');
    expect(error).toHaveBeenLastCalledWith('Kaydedilmedi. Rolünüz buna izin vermiyor.');
  });

  it('shows the feature’s own words alone, for the reason they are for', () => {
    const { error, warning } = spies();
    const own = { denied: 'Only owners may.', planLimit: 'Change the plan.' };
    toastsIn('en').failure(new ApiError(403), 'Not saved.', own);
    expect(error).toHaveBeenLastCalledWith('Only owners may.');
    toastsIn('en').failure(coded('plan-limit'), 'Not saved.', own);
    expect(warning).toHaveBeenLastCalledWith('Change the plan.');
    toastsIn('en').failure(new ApiError(404), 'Not saved.', own);
    expect(error).toHaveBeenLastCalledWith('Not saved. It no longer exists.');
  });
});

it('shows a success as it is', () => {
  const { success } = spies();
  toastsIn('en').success('Saved.');
  expect(success).toHaveBeenCalledExactlyOnceWith('Saved.');
});
