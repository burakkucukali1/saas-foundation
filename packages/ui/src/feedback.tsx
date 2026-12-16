import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from './cn.ts';

const ALERT_VARIANTS = {
  info: 'border-border bg-muted text-foreground',
  danger: 'border-danger bg-background text-danger',
} as const;

export interface AlertProps extends HTMLAttributes<HTMLDivElement> {
  readonly variant?: keyof typeof ALERT_VARIANTS;
}

/** A message box: `danger` is announced at once (role alert), `info` politely (role status). */
export function Alert({ variant = 'info', className, ...props }: AlertProps): ReactNode {
  return (
    <div
      role={variant === 'danger' ? 'alert' : 'status'}
      className={cn('rounded-md border px-4 py-3 text-sm', ALERT_VARIANTS[variant], className)}
      {...props}
    />
  );
}

export function Badge({ className, ...props }: HTMLAttributes<HTMLSpanElement>): ReactNode {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-sm bg-muted px-2 py-1 text-sm font-medium text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}
