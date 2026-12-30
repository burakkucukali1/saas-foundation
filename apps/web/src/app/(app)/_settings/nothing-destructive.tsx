import { Card, CardContent } from '@workspace/ui';
import { ShieldCheck } from 'lucide-react';
import type { ReactNode } from 'react';

/** The danger zone's empty state: why there is nothing to do here. */
export function NothingDestructive({ children }: { readonly children: ReactNode }): ReactNode {
  return (
    <Card data-testid="danger-zone-empty">
      <CardContent className="flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
        <ShieldCheck aria-hidden="true" className="size-6" />
        <p>{children}</p>
      </CardContent>
    </Card>
  );
}
