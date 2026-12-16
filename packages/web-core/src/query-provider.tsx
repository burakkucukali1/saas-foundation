'use client';

import { QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { getQueryClient } from './query-client.ts';

/** Gives client components the query client: put it in the root layout. */
export function QueryProvider({ children }: { readonly children: ReactNode }): ReactNode {
  return <QueryClientProvider client={getQueryClient()}>{children}</QueryClientProvider>;
}
