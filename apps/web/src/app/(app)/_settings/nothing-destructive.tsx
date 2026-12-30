import { Card, CardContent, Empty, EmptyDescription, EmptyHeader, EmptyMedia } from '@workspace/ui';
import { ShieldCheck } from 'lucide-react';
import type { ReactNode } from 'react';

/** The danger zone's empty state: why there is nothing to do here. */
export function NothingDestructive({ children }: { readonly children: ReactNode }): ReactNode {
  return (
    <Card data-testid="danger-zone-empty">
      <CardContent>
        <Empty>
          <EmptyHeader>
            <EmptyMedia>
              <ShieldCheck aria-hidden="true" />
            </EmptyMedia>
            <EmptyDescription>{children}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </CardContent>
    </Card>
  );
}
