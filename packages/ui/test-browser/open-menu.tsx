import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../src/index.ts';

// The page of the open-menu test: a menu shaped like the app's theme and language menus (a label, a
// separator and a radio group with one choice made), held open. A menu's content renders only in
// the browser, into a portal, so the test bundles this file and runs it in the page (support.ts).

/** The parts of the menu this page shows, as index.ts exports them. */
export const MENU_PARTS: readonly string[] = [
  'DropdownMenu',
  'DropdownMenuTrigger',
  'DropdownMenuContent',
  'DropdownMenuLabel',
  'DropdownMenuSeparator',
  'DropdownMenuRadioGroup',
  'DropdownMenuRadioItem',
];

/** The menu, open from the start; `modal={false}` as in the app (docs/adr/0043). */
export function OpenMenu(): ReactNode {
  return (
    <main className="flex justify-end bg-background p-6 font-sans text-foreground">
      <h1 className="sr-only">Menu</h1>
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost">Theme</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel>Theme</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup value="dark">
            <DropdownMenuRadioItem value="light">Light</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="dark">Dark</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="system">System</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </main>
  );
}

const root = typeof document === 'undefined' ? null : document.getElementById('root');
if (root !== null) createRoot(root).render(<OpenMenu />);
