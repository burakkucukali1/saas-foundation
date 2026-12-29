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
import type { Expectation } from './gallery.tsx';

// The page of the open-menu test: a menu shaped like the app's theme and language menus (a label, a
// separator and a radio group with one choice made), held open. A menu's content renders only in
// the browser, into a portal, so the test bundles this file and runs it in the page (support.ts).

/** A part of the open menu, and the styles it must take from the theme file. */
export interface MenuPart {
  /** The component names this part covers, as index.ts exports them. */
  readonly components: readonly string[];
  /** Its `data-slot`: the test checks the first element of the page with it. */
  readonly slot: string;
  /** Whether the test focuses it first, for the styles of a highlighted item. */
  readonly focus?: boolean;
  readonly expect: readonly Expectation[];
}

export const MENU_PARTS: readonly MenuPart[] = [
  {
    components: ['DropdownMenu', 'DropdownMenuContent'],
    slot: 'dropdown-menu-content',
    expect: [
      { property: 'background-color', value: (t) => t.color.popover },
      { property: 'color', value: (t) => t.color['popover-foreground'] },
      { property: 'border-top-color', value: (t) => t.color.border },
      { property: 'border-top-left-radius', value: (t) => t.radius.md },
    ],
  },
  {
    components: ['DropdownMenuTrigger'],
    slot: 'dropdown-menu-trigger',
    expect: [{ property: 'color', value: (t) => t.color.foreground }],
  },
  {
    components: ['DropdownMenuLabel'],
    slot: 'dropdown-menu-label',
    expect: [
      { property: 'font-weight', value: (t) => t.fontWeight.medium },
      { property: 'font-size', value: (t) => t.text.sm.size },
    ],
  },
  {
    components: ['DropdownMenuSeparator'],
    slot: 'dropdown-menu-separator',
    expect: [{ property: 'background-color', value: (t) => t.color.border }],
  },
  {
    components: ['DropdownMenuRadioGroup', 'DropdownMenuRadioItem'],
    slot: 'dropdown-menu-radio-item',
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
        </DropdownMenuContent>
      </DropdownMenu>
    </main>
  );
}

const root = typeof document === 'undefined' ? null : document.getElementById('root');
if (root !== null) createRoot(root).render(<OpenMenu />);
