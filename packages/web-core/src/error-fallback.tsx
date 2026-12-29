'use client';

import { Alert, Button } from '@workspace/ui';
import type { ReactNode } from 'react';

export interface ErrorFallbackProps {
  readonly title: string;
  readonly retryLabel: string;
  /** Next.js's `reset` (error.tsx) or the caller's own retry. */
  readonly onRetry: () => void;
}

/**
 * What an error boundary shows (an app's error.tsx renders it). It never shows the error's message:
 * that could hold internals. The server logs the error with its digest instead.
 */
export function ErrorFallback({ title, retryLabel, onRetry }: ErrorFallbackProps): ReactNode {
  return (
    <div className="flex flex-col items-start gap-4">
      <Alert variant="destructive">{title}</Alert>
      <Button variant="outline" onClick={onRetry}>
        {retryLabel}
      </Button>
    </div>
  );
}
