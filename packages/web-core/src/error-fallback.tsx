'use client';

import { Alert, Button } from '@workspace/ui';
import type { ReactNode } from 'react';

export interface ErrorFallbackProps {
  readonly title: string;
  readonly retryLabel: string;
  /** Next.js's `reset` (error.tsx) or the caller's own retry. */
  readonly onRetry: () => void;
  /** This page's path and query: without JavaScript, retrying is loading it again. */
  readonly retryHref: string;
}

/**
 * What an error boundary shows (an app's error.tsx renders it). It never shows the error's message:
 * that could hold internals. The server logs the error with its digest instead.
 *
 * The retry button needs a script. Without JavaScript it is not shown (`noscript:`), and a link that
 * loads the page again takes its place (docs/adr/0046).
 */
export function ErrorFallback({
  title,
  retryLabel,
  onRetry,
  retryHref,
}: ErrorFallbackProps): ReactNode {
  return (
    <div className="flex flex-col items-start gap-4">
      <Alert variant="destructive">{title}</Alert>
      <Button variant="outline" onClick={onRetry} className="noscript:hidden">
        {retryLabel}
      </Button>
      <noscript>
        <Button asChild variant="outline">
          <a href={retryHref}>{retryLabel}</a>
        </Button>
      </noscript>
    </div>
  );
}
