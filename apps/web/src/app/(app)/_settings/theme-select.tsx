'use client';

import { Label, NativeSelect, NativeSelectOption } from '@workspace/ui';
import { useTranslations } from 'next-intl';
import { useTheme } from 'next-themes';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { THEME_CHOICES } from '../../_shell/theme-toggle.tsx';

/** Light, dark or the system's mode, as in the header's menu; it applies at once (docs/adr/0043). */
export function ThemeSelect(): ReactNode {
  const t = useTranslations('layout.theme');
  const { theme, setTheme } = useTheme();
  const id = useId();
  // The choice is this browser's: the server cannot know it, so it shows once React runs.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(true);
  }, []);
  return (
    <div className="flex flex-col gap-1 noscript:hidden">
      <Label htmlFor={id}>{t('label')}</Label>
      <NativeSelect
        id={id}
        value={ready ? (theme ?? 'system') : 'system'}
        disabled={!ready}
        onChange={(event) => {
          setTheme(event.target.value);
        }}
      >
        {THEME_CHOICES.map((choice) => (
          <NativeSelectOption key={choice} value={choice}>
            {t(choice)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  );
}
