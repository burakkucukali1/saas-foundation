'use client';

// shadcn/ui's Separator (shadcn add separator; docs/adr/0041): a thin line between two parts. Without
// the vertical form, which nothing uses. Decorative unless said otherwise: screen readers skip it.

import { Separator as SeparatorPrimitive } from 'radix-ui';
import type * as React from 'react';
import { cn } from '../lib/utils.ts';

function Separator({
  className,
  decorative = true,
  ...props
}: Omit<React.ComponentProps<typeof SeparatorPrimitive.Root>, 'orientation'>): React.ReactNode {
  return (
    <SeparatorPrimitive.Root
      data-slot="separator"
      decorative={decorative}
      className={cn('h-px w-full shrink-0 bg-border', className)}
      {...props}
    />
  );
}

export { Separator };
