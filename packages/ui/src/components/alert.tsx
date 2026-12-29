// shadcn/ui's Alert (shadcn add alert), with the theme's tokens only (docs/adr/0041). The icon is
// placed as in shadcn/ui's earlier Alert (absolute, with room kept on the left) instead of a grid of
// arbitrary column widths. A `destructive` alert is announced at once (role alert), any other one
// politely (role status), unless the caller passes a role.
import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';
import { cn } from '../lib/utils.ts';

const alertVariants = cva(
  'relative flex w-full flex-col gap-0.5 rounded-lg border px-4 py-3 text-sm has-[>svg]:pl-11 [&>svg]:absolute [&>svg]:top-3.5 [&>svg]:left-4 [&>svg]:size-4 [&>svg]:text-current',
  {
    variants: {
      variant: {
        default: 'bg-card text-card-foreground',
        destructive:
          'border-destructive bg-card text-destructive *:data-[slot=alert-description]:text-destructive [&>svg]:text-current',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

function Alert({
  className,
  variant,
  role,
  ...props
}: React.ComponentProps<'div'> & VariantProps<typeof alertVariants>): React.ReactNode {
  return (
    <div
      data-slot="alert"
      role={role ?? (variant === 'destructive' ? 'alert' : 'status')}
      className={cn(alertVariants({ variant }), className)}
      {...props}
    />
  );
}

function AlertTitle({ className, ...props }: React.ComponentProps<'div'>): React.ReactNode {
  return (
    <div
      data-slot="alert-title"
      className={cn('line-clamp-1 min-h-4 font-medium', className)}
      {...props}
    />
  );
}

function AlertDescription({ className, ...props }: React.ComponentProps<'div'>): React.ReactNode {
  return (
    <div
      data-slot="alert-description"
      className={cn('grid justify-items-start gap-1 text-sm text-muted-foreground', className)}
      {...props}
    />
  );
}

export { Alert, AlertTitle, AlertDescription };
