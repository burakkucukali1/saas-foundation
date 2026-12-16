import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from './cn.ts';

type DivProps = HTMLAttributes<HTMLDivElement>;

export function Card({ className, ...props }: DivProps): ReactNode {
  return (
    <div
      className={cn(
        'rounded-lg border border-border bg-surface text-surface-foreground',
        className,
      )}
      {...props}
    />
  );
}

export function CardHeader({ className, ...props }: DivProps): ReactNode {
  return <div className={cn('flex flex-col gap-1 p-6', className)} {...props} />;
}

export function CardTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>): ReactNode {
  return <h2 className={cn('text-lg font-semibold', className)} {...props} />;
}

export function CardDescription({
  className,
  ...props
}: HTMLAttributes<HTMLParagraphElement>): ReactNode {
  return <p className={cn('text-sm text-muted-foreground', className)} {...props} />;
}

export function CardContent({ className, ...props }: DivProps): ReactNode {
  return <div className={cn('px-6 pb-6', className)} {...props} />;
}
