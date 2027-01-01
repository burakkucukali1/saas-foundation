'use client';

import { Button, Tooltip, TooltipContent, TooltipTrigger } from '@workspace/ui';
import type { ComponentProps, ReactNode } from 'react';

/**
 * A button that shows an icon only (docs/adr/0059): its accessible name says what it does and to
 * what, and the tooltip says it in short, on hover and on keyboard focus. It takes the props of a
 * button, so it can be the trigger of a dialog (`asChild`).
 */
export function IconButton({
  tooltip,
  ...button
}: Omit<ComponentProps<typeof Button>, 'aria-label' | 'size' | 'asChild'> & {
  readonly 'aria-label': string;
  readonly tooltip: string;
}): ReactNode {
  return (
    <Tooltip>
      <TooltipTrigger
        asChild
        onFocus={(event) => {
          // Not when a dialog closed with the pointer gives the focus back.
          if (!event.currentTarget.matches(':focus-visible')) event.preventDefault();
        }}
      >
        <Button variant="ghost" size="icon-sm" {...button} />
      </TooltipTrigger>
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  );
}
