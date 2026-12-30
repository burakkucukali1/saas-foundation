import type { ReactNode } from 'react';

/** The top of every page of the app: its name, and in one line what it is for (docs/adr/0054). */
export function PageHeader({
  title,
  description,
  testId,
}: {
  readonly title: string;
  readonly description?: string;
  readonly testId?: string;
}): ReactNode {
  return (
    <header className="flex flex-col gap-1">
      <h1 className="text-xl font-semibold wrap-anywhere" data-testid={testId}>
        {title}
      </h1>
      {description !== undefined && <p className="text-sm text-muted-foreground">{description}</p>}
    </header>
  );
}
