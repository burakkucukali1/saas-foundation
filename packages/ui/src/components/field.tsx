// The parts of shadcn/ui's Field that the app's forms use (shadcn add field), with the theme's tokens
// only (docs/adr/0041, 0054): a label, a control, a hint and what is wrong, one below the other. The
// error is an `alert`, so screen readers say it when it appears.
import type * as React from 'react';
import { cn } from '../lib/utils.ts';

/** One form field. A select in it is as wide as an input. */
function Field({ className, ...props }: React.ComponentProps<'div'>): React.ReactNode {
  return (
    <div
      data-slot="field"
      className={cn(
        'flex min-w-0 flex-col gap-2 [&>[data-slot=native-select-wrapper]]:w-full',
        className,
      )}
      {...props}
    />
  );
}

function FieldDescription({ className, ...props }: React.ComponentProps<'p'>): React.ReactNode {
  return (
    <p
      data-slot="field-description"
      className={cn('text-sm text-muted-foreground', className)}
      {...props}
    />
  );
}

function FieldError({ className, ...props }: React.ComponentProps<'p'>): React.ReactNode {
  return (
    <p
      role="alert"
      data-slot="field-error"
      className={cn('text-sm text-destructive', className)}
      {...props}
    />
  );
}

export { Field, FieldDescription, FieldError };
