// shadcn/ui's Sonner (shadcn add sonner), with the theme's tokens only (docs/adr/0049). Sonner
// places and animates the toasts; `unstyled` leaves every colour, size and font to the classes here,
// so light and dark come from the theme file as for any component, and shadcn's next-themes import
// and inline style are not needed.
'use client';

import { CircleCheck, CircleX, TriangleAlert, X } from 'lucide-react';
import type * as React from 'react';
import { Toaster as Sonner, toast, type ToasterProps } from 'sonner';

/** How long a toast stays, in milliseconds; it waits under the pointer, and after Alt+T. */
const TOAST_DURATION_MS = 6000;

export interface ToasterLabels {
  /** The name of the region that holds the toasts. */
  readonly region: string;
  /** The name of a toast's close button. */
  readonly close: string;
}

function Toaster({
  labels,
  ...props
}: { readonly labels: ToasterLabels } & Omit<
  ToasterProps,
  'customAriaLabel' | 'icons' | 'theme' | 'toastOptions'
>): React.ReactNode {
  return (
    <Sonner
      closeButton
      duration={TOAST_DURATION_MS}
      customAriaLabel={labels.region}
      icons={{
        success: <CircleCheck aria-hidden="true" className="size-4 text-success" />,
        warning: <TriangleAlert aria-hidden="true" className="size-4 text-warning" />,
        error: <CircleX aria-hidden="true" className="size-4 text-destructive" />,
        close: <X aria-hidden="true" className="size-4" />,
      }}
      toastOptions={{
        unstyled: true,
        closeButtonAriaLabel: labels.close,
        classNames: {
          toast:
            'flex w-full items-start gap-3 rounded-lg border bg-popover p-4 font-sans text-sm text-popover-foreground focus-visible:ring-2 focus-visible:ring-ring',
          icon: 'mt-0.5 shrink-0',
          content: 'min-w-0 flex-1',
          title: 'font-medium',
          closeButton:
            'order-last shrink-0 cursor-pointer rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
        },
      }}
      {...props}
    />
  );
}

export { Toaster, toast };
