import { House, Settings } from 'lucide-react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Header,
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from '../src/index.ts';
import { times } from './gallery.tsx';
import type { LivePart } from './live.ts';

// The page of the sidebar test (docs/adr/0051): a frame like the app's, with the sidebar open, icons
// only with a tooltip, or on a phone in a sheet. The test clicks the buttons as a viewer does.

export const SIDEBAR_PARTS: readonly LivePart[] = [
  {
    components: ['SidebarProvider', 'Sidebar'],
    selector: '[data-slot="sidebar"]',
    expect: [
      { property: 'background-color', value: (t) => t.color.card },
      { property: 'color', value: (t) => t.color['card-foreground'] },
    ],
  },
  {
    components: ['SidebarHeader', 'SidebarContent', 'SidebarGroup', 'SidebarMenu'],
    selector: '[data-slot="sidebar-content"]',
    expect: [{ property: 'padding-left', value: (t) => times(t.spacing, 2) }],
  },
  {
    components: ['SidebarFooter'],
    selector: '[data-slot="sidebar-footer"]',
    expect: [{ property: 'border-top-color', value: (t) => t.color.border }],
  },
  {
    components: ['SidebarGroupLabel'],
    selector: '[data-slot="sidebar-group-label"]',
    expect: [
      { property: 'color', value: (t) => t.color['muted-foreground'] },
      { property: 'font-size', value: (t) => t.text.xs.size },
      { property: 'font-weight', value: (t) => t.fontWeight.medium },
    ],
  },
  {
    components: ['SidebarMenuItem', 'SidebarMenuButton'],
    selector: '[data-slot="sidebar-menu-button"][data-active="true"]',
    expect: [
      { property: 'background-color', value: (t) => t.color.accent },
      { property: 'color', value: (t) => t.color['accent-foreground'] },
      { property: 'border-left-color', value: (t) => t.color.primary },
      { property: 'font-weight', value: (t) => t.fontWeight.medium },
      { property: 'height', value: (t) => times(t.spacing, 9) },
    ],
  },
  {
    components: ['SidebarTrigger'],
    selector: '[data-slot="sidebar-trigger"]',
    expect: [{ property: 'color', value: (t) => t.color['card-foreground'] }],
  },
];

/** Shown only while the sidebar is collapsed and an item has the pointer or the focus. */
export const TOOLTIP_PART: LivePart = {
  components: ['Tooltip', 'TooltipContent', 'TooltipProvider', 'TooltipTrigger'],
  selector: '[data-slot="tooltip-content"]',
  expect: [
    { property: 'background-color', value: (t) => t.color.foreground },
    { property: 'color', value: (t) => t.color.background },
    { property: 'font-size', value: (t) => t.text.xs.size },
  ],
};

/** Shown only on a phone. */
export const SHEET_PART: LivePart = {
  components: [],
  selector: '[data-slot="sheet-content"]',
  expect: [
    { property: 'background-color', value: (t) => t.color.card },
    { property: 'color', value: (t) => t.color['card-foreground'] },
  ],
};

function Items(): ReactNode {
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton asChild isActive tooltip="Home">
          <a href="#home" aria-current="page">
            <House aria-hidden="true" />
            <span>Home</span>
          </a>
        </SidebarMenuButton>
      </SidebarMenuItem>
      <SidebarMenuItem>
        <SidebarMenuButton asChild tooltip="Settings">
          <a href="#settings">
            <Settings aria-hidden="true" />
            <span>Settings</span>
          </a>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function Frame({ open }: { readonly open: boolean }): ReactNode {
  return (
    <SidebarProvider open={open} onOpenChange={render}>
      <Sidebar id="specimen-sidebar" label="Sidebar" closeLabel="Close menu">
        <SidebarHeader>North</SidebarHeader>
        <SidebarContent aria-label="Main navigation">
          <SidebarGroup>
            <SidebarGroupLabel>General</SidebarGroupLabel>
            <Items />
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter>
          <SidebarMenuButton tooltip="Sign out">
            <Settings aria-hidden="true" />
            <span>Sign out</span>
          </SidebarMenuButton>
        </SidebarFooter>
      </Sidebar>
      <div className="flex flex-1 flex-col bg-background font-sans text-foreground">
        <Header>
          <SidebarTrigger controls="specimen-sidebar" label="Menu" />
        </Header>
        <main className="p-6">
          <h1>Page</h1>
        </main>
      </div>
    </SidebarProvider>
  );
}

const element = typeof document === 'undefined' ? null : document.getElementById('root');
const root = element === null ? undefined : createRoot(element);

function render(open: boolean): void {
  root?.render(<Frame open={open} />);
}

render(true);
