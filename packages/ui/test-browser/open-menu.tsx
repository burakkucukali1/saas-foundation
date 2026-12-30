import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../src/index.ts';
import type { LivePart } from './live.ts';

// The page of the open-menu test: a menu shaped like the app's theme and language menus (a label, a
// separator, a radio group with one choice made and an action), held open. A menu's content renders only in
// the browser, into a portal, so the test bundles this file and runs it in the page (support.ts).

export const MENU_PARTS: readonly LivePart[] = [
  {
    components: ['DropdownMenu', 'DropdownMenuContent'],
    selector: '[data-slot="dropdown-menu-content"]',
    expect: [
      { property: 'background-color', value: (t) => t.color.popover },
      { property: 'color', value: (t) => t.color['popover-foreground'] },
      { property: 'border-top-color', value: (t) => t.color.border },
      { property: 'border-top-left-radius', value: (t) => t.radius.md },
    ],
  },
  {
    components: ['DropdownMenuTrigger'],
    selector: '[data-slot="dropdown-menu-trigger"]',
    expect: [{ property: 'color', value: (t) => t.color.foreground }],
  },
  {
    components: ['DropdownMenuLabel'],
    selector: '[data-slot="dropdown-menu-label"]',
    expect: [
      { property: 'font-weight', value: (t) => t.fontWeight.medium },
      { property: 'font-size', value: (t) => t.text.sm.size },
    ],
  },
  {
    components: ['DropdownMenuSeparator'],
    selector: '[data-slot="dropdown-menu-separator"]',
    expect: [{ property: 'background-color', value: (t) => t.color.border }],
  },
  {
    components: ['DropdownMenuItem'],
    selector: '[data-slot="dropdown-menu-item"]',
    focus: true,
    expect: [
      { property: 'background-color', value: (t) => t.color.accent },
      { property: 'color', value: (t) => t.color['accent-foreground'] },
    ],
  },
  {
    components: ['DropdownMenuRadioGroup', 'DropdownMenuRadioItem'],
    selector: '[data-slot="dropdown-menu-radio-item"]',
    focus: true,
    expect: [
      { property: 'background-color', value: (t) => t.color.accent },
      { property: 'color', value: (t) => t.color['accent-foreground'] },
      { property: 'border-top-left-radius', value: (t) => t.radius.sm },
    ],
  },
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
          <DropdownMenuItem>Reset</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </main>
  );
}

const root = typeof document === 'undefined' ? null : document.getElementById('root');
if (root !== null) createRoot(root).render(<OpenMenu />);
