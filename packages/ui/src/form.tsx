import type {
  InputHTMLAttributes,
  LabelHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
} from 'react';
import { cn } from './cn.ts';

const FIELD = cn(
  'h-10 w-full rounded-md border border-input bg-background px-3 text-base text-foreground',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
  'disabled:cursor-not-allowed disabled:opacity-50',
);

export function Label({ className, ...props }: LabelHTMLAttributes<HTMLLabelElement>): ReactNode {
  // The caller passes htmlFor, or wraps the control.
  return <label className={cn('text-sm font-medium text-foreground', className)} {...props} />;
}

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>): ReactNode {
  return <input className={cn(FIELD, className)} {...props} />;
}

/**
 * A native checkbox, coloured by the theme: keyboard and screen reader behaviour come from the
 * browser. The caller labels it, by wrapping it in a Label or with htmlFor.
 */
export function Checkbox({
  className,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>): ReactNode {
  return (
    <input
      type="checkbox"
      className={cn(
        'size-4 shrink-0 accent-primary',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        'disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...props}
    />
  );
}

/** A native select: keyboard, screen reader and mobile behaviour come from the browser. */
export function Select({
  className,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement>): ReactNode {
  return <select className={cn(FIELD, className)} {...props} />;
}
