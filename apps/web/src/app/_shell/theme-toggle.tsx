'use client';

import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@workspace/ui';
import { Moon, Sun } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useTheme } from 'next-themes';
import { useEffect, useState, type ReactNode } from 'react';

/** The choices, in the menu's order: `system` follows the device's setting. */
export const THEME_CHOICES = ['light', 'dark', 'system'] as const;

/**
 * The header's light, dark or system choice (docs/adr/0043): shadcn/ui's DropdownMenu, a radio
 * group, so screen readers hear which one is chosen. next-themes keeps the choice in the browser
 * (localStorage) and applies it on the next page before it paints. The button shows a sun in light
 * mode and a moon in dark mode, by CSS, so it renders the same on the server.
 *
 * Without JavaScript the menu cannot open and nothing could store a choice, so the button is not
 * shown (`noscript:`), and the page follows the system's colour scheme (docs/adr/0046).
 *
 * `modal={false}`: a modal menu locks page scrolling with a style element of its own, which the
 * Content-Security-Policy refuses.
 */
export function ThemeToggle(): ReactNode {
  const t = useTranslations('layout.theme');
  const { theme, setTheme } = useTheme();
  // Until React has attached the handlers, the button does nothing; `data-ready` says they are
  // attached (the e2e tests wait for it, as for the language switch).
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(true);
  }, []);

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          data-ready={ready ? 'true' : undefined}
          className="noscript:hidden"
        >
          <Sun aria-hidden="true" className="dark:hidden" />
          <Moon aria-hidden="true" className="hidden dark:block" />
          <span className="sr-only">{t('label')}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>{t('label')}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup value={theme ?? 'system'} onValueChange={setTheme}>
          {THEME_CHOICES.map((choice) => (
            <DropdownMenuRadioItem key={choice} value={choice}>
              {t(choice)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
