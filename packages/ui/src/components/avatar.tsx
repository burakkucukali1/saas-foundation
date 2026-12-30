'use client';

// shadcn/ui's Avatar (shadcn add avatar), with the theme's tokens only (docs/adr/0041, 0051). The parts
// for a picture, a badge and a group are left out: avatars here are initials. `square` is ours, for
// a workspace, so it is told apart from a person.

import { Avatar as AvatarPrimitive } from 'radix-ui';
import type * as React from 'react';
import { cn } from '../lib/utils.ts';

function Avatar({
  className,
  size = 'default',
  square = false,
  ...props
}: React.ComponentProps<typeof AvatarPrimitive.Root> & {
  size?: 'default' | 'sm' | 'lg';
  square?: boolean;
}): React.ReactNode {
  return (
    <AvatarPrimitive.Root
      data-slot="avatar"
      data-size={size}
      className={cn(
        'group/avatar relative flex size-8 shrink-0 overflow-hidden rounded-full select-none data-[size=lg]:size-10 data-[size=sm]:size-6',
        square && 'rounded-md',
        className,
      )}
      {...props}
    />
  );
}

/** The initials. They repeat a name that stands beside them, so hide the avatar from readers there. */
function AvatarFallback({
  className,
  ...props
}: React.ComponentProps<typeof AvatarPrimitive.Fallback>): React.ReactNode {
  return (
    <AvatarPrimitive.Fallback
      data-slot="avatar-fallback"
      className={cn(
        'flex size-full items-center justify-center bg-primary text-xs font-medium text-primary-foreground',
        className,
      )}
      {...props}
    />
  );
}

export { Avatar, AvatarFallback };
