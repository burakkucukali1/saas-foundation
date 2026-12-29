import type { Tokens } from '@workspace/design-tokens';
import type { ReactNode } from 'react';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Checkbox,
  DropdownMenu,
  DropdownMenuTrigger,
  Header,
  Input,
  Label,
  NativeSelect,
  NativeSelectOptGroup,
  NativeSelectOption,
  NavLink,
  Sidebar,
  SidebarHeading,
  SkipLink,
} from '../src/index.ts';

// Every component of the package (shadcn/ui, docs/adr/0041), with the computed styles each one must
// take from the theme file. The theme test renders this page once per theme file and compares
// each style with that file.

/** A CSS property and the theme value it must have. */
export interface Expectation {
  readonly property:
    | 'background-color'
    | 'color'
    | 'border-top-color'
    | 'border-top-left-radius'
    | 'font-size'
    | 'font-weight'
    | 'font-family'
    | 'height'
    | 'padding-left';
  /** The value in light mode; in dark mode the same, from the dark colours (docs/adr/0043). */
  readonly value: (tokens: Tokens) => string;
  /** Where a `dark:` class gives a component another value, the value in dark mode. */
  readonly dark?: (tokens: Tokens) => string;
}

/** Tailwind's opacity modifier, as it writes `bg-input/30`. */
const faded = (color: string, percent: number): string =>
  `color-mix(in oklab, ${color} ${String(percent)}%, transparent)`;

/** The theme a specimen sees in dark mode: the dark colours in place of the light ones. */
export function inDark(tokens: Tokens): Tokens {
  return { ...tokens, color: tokens.colorDark };
}

export interface Specimen {
  /** The component names this specimen covers, as index.ts exports them. */
  readonly components: readonly string[];
  readonly id: string;
  readonly element: ReactNode;
  /** The element the expectations apply to, inside the specimen: its first child by default. */
  readonly target?: string;
  readonly expect: readonly Expectation[];
}

const times = (length: string, factor: number): string =>
  `${String(Number.parseFloat(length) * factor)}rem`;

export const SPECIMENS: readonly Specimen[] = [
  {
    components: ['Button'],
    id: 'button-default',
    element: <Button>Save</Button>,
    expect: [
      { property: 'background-color', value: (t) => t.color.primary },
      { property: 'color', value: (t) => t.color['primary-foreground'] },
      { property: 'border-top-left-radius', value: (t) => t.radius.md },
      { property: 'font-size', value: (t) => t.text.sm.size },
      { property: 'font-weight', value: (t) => t.fontWeight.medium },
      { property: 'font-family', value: (t) => t.font.sans },
      { property: 'height', value: (t) => times(t.spacing, 9) },
      { property: 'padding-left', value: (t) => times(t.spacing, 4) },
    ],
  },
  {
    components: ['Button'],
    id: 'button-secondary',
    element: (
      <Button variant="secondary" size="sm">
        Cancel
      </Button>
    ),
    expect: [
      { property: 'background-color', value: (t) => t.color.secondary },
      { property: 'color', value: (t) => t.color['secondary-foreground'] },
      { property: 'height', value: (t) => times(t.spacing, 8) },
    ],
  },
  {
    components: ['Button'],
    id: 'button-outline',
    element: <Button variant="outline">Back</Button>,
    expect: [
      {
        property: 'background-color',
        value: (t) => t.color.background,
        dark: (t) => faded(t.color.input, 30),
      },
      {
        property: 'border-top-color',
        value: (t) => t.color.border,
        dark: (t) => t.color.input,
      },
    ],
  },
  {
    components: ['Button'],
    id: 'button-destructive',
    element: <Button variant="destructive">Delete</Button>,
    expect: [
      {
        property: 'background-color',
        value: (t) => t.color.destructive,
        dark: (t) => faded(t.color.destructive, 60),
      },
      { property: 'color', value: (t) => t.color['destructive-foreground'] },
    ],
  },
  {
    components: [
      'Card',
      'CardHeader',
      'CardTitle',
      'CardDescription',
      'CardAction',
      'CardContent',
      'CardFooter',
    ],
    id: 'card',
    element: (
      <Card>
        <CardHeader>
          <CardTitle>Workspace</CardTitle>
          <CardDescription>Shared by the team.</CardDescription>
          <CardAction>
            <Badge>New</Badge>
          </CardAction>
        </CardHeader>
        <CardContent>Three people work here.</CardContent>
        <CardFooter>Updated today.</CardFooter>
      </Card>
    ),
    expect: [
      { property: 'background-color', value: (t) => t.color.card },
      { property: 'color', value: (t) => t.color['card-foreground'] },
      { property: 'border-top-color', value: (t) => t.color.border },
      { property: 'border-top-left-radius', value: (t) => t.radius.xl },
    ],
  },
  {
    components: ['CardHeader'],
    id: 'card-header',
    element: <CardHeader>Header</CardHeader>,
    expect: [{ property: 'padding-left', value: (t) => times(t.spacing, 6) }],
  },
  {
    components: ['CardContent'],
    id: 'card-content',
    element: <CardContent>Content</CardContent>,
    expect: [{ property: 'padding-left', value: (t) => times(t.spacing, 6) }],
  },
  {
    components: ['CardFooter'],
    id: 'card-footer',
    element: <CardFooter>Footer</CardFooter>,
    expect: [{ property: 'padding-left', value: (t) => times(t.spacing, 6) }],
  },
  {
    components: ['CardDescription'],
    id: 'card-description',
    element: <CardDescription>Shared by the team.</CardDescription>,
    expect: [
      { property: 'color', value: (t) => t.color['muted-foreground'] },
      { property: 'font-size', value: (t) => t.text.sm.size },
    ],
  },
  {
    components: ['CardTitle'],
    id: 'card-title',
    element: <CardTitle>Workspace</CardTitle>,
    expect: [{ property: 'font-weight', value: (t) => t.fontWeight.semibold }],
  },
  {
    components: ['Label'],
    id: 'label',
    element: <Label htmlFor="specimen-name">Name</Label>,
    expect: [
      { property: 'font-size', value: (t) => t.text.sm.size },
      { property: 'font-weight', value: (t) => t.fontWeight.medium },
    ],
  },
  {
    components: ['Input'],
    id: 'input',
    element: <Input id="specimen-name" defaultValue="North team" />,
    expect: [
      { property: 'border-top-color', value: (t) => t.color.input },
      { property: 'border-top-left-radius', value: (t) => t.radius.md },
      // `md:text-sm`: the test's window is wider than the theme's `md` breakpoint.
      { property: 'font-size', value: (t) => t.text.sm.size },
      { property: 'height', value: (t) => times(t.spacing, 9) },
    ],
  },
  {
    components: ['NativeSelect', 'NativeSelectOptGroup', 'NativeSelectOption'],
    id: 'native-select',
    element: (
      <NativeSelect aria-label="Workspace" defaultValue="north">
        <NativeSelectOptGroup label="Teams">
          <NativeSelectOption value="north">North</NativeSelectOption>
          <NativeSelectOption value="south">South</NativeSelectOption>
        </NativeSelectOptGroup>
      </NativeSelect>
    ),
    target: 'select',
    expect: [
      { property: 'border-top-color', value: (t) => t.color.input },
      { property: 'border-top-left-radius', value: (t) => t.radius.md },
      { property: 'font-size', value: (t) => t.text.sm.size },
      { property: 'height', value: (t) => times(t.spacing, 9) },
    ],
  },
  {
    components: ['NativeSelectOption'],
    id: 'native-select-option',
    element: (
      <NativeSelect aria-label="Region" defaultValue="east">
        <NativeSelectOption value="east">East</NativeSelectOption>
      </NativeSelect>
    ),
    target: 'option',
    expect: [
      { property: 'background-color', value: (t) => t.color.popover },
      { property: 'color', value: (t) => t.color['popover-foreground'] },
    ],
  },
  {
    components: ['Checkbox'],
    id: 'checkbox',
    element: <Checkbox aria-label="Can read items" defaultChecked />,
    expect: [
      { property: 'background-color', value: (t) => t.color.primary },
      { property: 'border-top-color', value: (t) => t.color.primary },
      { property: 'border-top-left-radius', value: (t) => t.radius.sm },
      { property: 'height', value: (t) => times(t.spacing, 4) },
    ],
  },
  {
    components: ['DropdownMenu', 'DropdownMenuTrigger'],
    id: 'dropdown-menu-trigger',
    element: (
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost">Theme</Button>
        </DropdownMenuTrigger>
      </DropdownMenu>
    ),
    expect: [
      { property: 'color', value: (t) => t.color.foreground },
      { property: 'font-size', value: (t) => t.text.sm.size },
      { property: 'border-top-left-radius', value: (t) => t.radius.md },
    ],
  },
  {
    components: ['Alert', 'AlertTitle', 'AlertDescription'],
    id: 'alert-destructive',
    element: (
      <Alert variant="destructive">
        <AlertTitle>Not saved</AlertTitle>
        <AlertDescription>The role could not be saved.</AlertDescription>
      </Alert>
    ),
    expect: [
      { property: 'color', value: (t) => t.color.destructive },
      { property: 'border-top-color', value: (t) => t.color.destructive },
      { property: 'border-top-left-radius', value: (t) => t.radius.lg },
    ],
  },
  {
    components: ['AlertDescription'],
    id: 'alert-destructive-description',
    element: (
      <Alert variant="destructive">
        <AlertDescription>The role could not be saved.</AlertDescription>
      </Alert>
    ),
    target: '[data-slot=alert-description]',
    expect: [{ property: 'color', value: (t) => t.color.destructive }],
  },
  {
    components: ['Alert'],
    id: 'alert-default',
    element: <Alert>Saved.</Alert>,
    expect: [
      { property: 'background-color', value: (t) => t.color.card },
      { property: 'color', value: (t) => t.color['card-foreground'] },
    ],
  },
  {
    components: ['AlertTitle'],
    id: 'alert-title',
    element: <AlertTitle>Saved</AlertTitle>,
    expect: [{ property: 'font-weight', value: (t) => t.fontWeight.medium }],
  },
  {
    components: ['AlertDescription'],
    id: 'alert-description',
    element: <AlertDescription>The role was saved.</AlertDescription>,
    expect: [
      { property: 'color', value: (t) => t.color['muted-foreground'] },
      { property: 'font-size', value: (t) => t.text.sm.size },
    ],
  },
  {
    components: ['Badge'],
    id: 'badge',
    element: <Badge>Owner</Badge>,
    expect: [
      { property: 'background-color', value: (t) => t.color.primary },
      { property: 'color', value: (t) => t.color['primary-foreground'] },
      { property: 'font-size', value: (t) => t.text.xs.size },
    ],
  },
  {
    components: ['Badge'],
    id: 'badge-secondary',
    element: <Badge variant="secondary">Member</Badge>,
    expect: [
      { property: 'background-color', value: (t) => t.color.secondary },
      { property: 'color', value: (t) => t.color['secondary-foreground'] },
    ],
  },
  {
    components: ['Header'],
    id: 'header',
    element: <Header>North team</Header>,
    expect: [
      { property: 'background-color', value: (t) => t.color.card },
      { property: 'color', value: (t) => t.color['card-foreground'] },
      { property: 'border-top-color', value: (t) => t.color.border },
      { property: 'padding-left', value: (t) => times(t.spacing, 4) },
    ],
  },
  {
    components: ['Sidebar', 'SidebarHeading', 'NavLink'],
    id: 'sidebar',
    element: (
      <Sidebar label="Specimen navigation">
        <SidebarHeading>North</SidebarHeading>
        <NavLink href="#overview" current>
          Overview
        </NavLink>
        <NavLink href="#roles">Roles</NavLink>
      </Sidebar>
    ),
    expect: [
      { property: 'background-color', value: (t) => t.color.muted },
      { property: 'color', value: (t) => t.color.foreground },
      { property: 'padding-left', value: (t) => times(t.spacing, 3) },
    ],
  },
  {
    components: ['SidebarHeading'],
    id: 'sidebar-heading',
    element: <SidebarHeading>North</SidebarHeading>,
    expect: [
      { property: 'color', value: (t) => t.color['muted-foreground'] },
      { property: 'font-size', value: (t) => t.text.sm.size },
      { property: 'font-weight', value: (t) => t.fontWeight.semibold },
    ],
  },
  {
    components: ['NavLink'],
    id: 'nav-link-current',
    element: (
      <NavLink href="#current" current>
        Overview
      </NavLink>
    ),
    expect: [
      { property: 'background-color', value: (t) => t.color.primary },
      { property: 'color', value: (t) => t.color['primary-foreground'] },
      { property: 'border-top-left-radius', value: (t) => t.radius.md },
      { property: 'font-weight', value: (t) => t.fontWeight.medium },
    ],
  },
  {
    components: ['NavLink'],
    id: 'nav-link',
    element: <NavLink href="#other">Members</NavLink>,
    expect: [
      { property: 'color', value: (t) => t.color.foreground },
      { property: 'font-size', value: (t) => t.text.sm.size },
    ],
  },
  {
    components: ['SkipLink'],
    id: 'skip-link',
    element: <SkipLink href="#specimen-name">Skip to content</SkipLink>,
    expect: [
      { property: 'background-color', value: (t) => t.color.primary },
      { property: 'color', value: (t) => t.color['primary-foreground'] },
    ],
  },
];

/**
 * Components this static page cannot show: a menu's content renders only in the browser, into a
 * portal, once the menu is open. apps/web/e2e/theme.spec.ts opens the app's theme menu and checks
 * that its content takes the theme's colours in both modes and passes axe (docs/adr/0043).
 */
export const SHOWN_IN_THE_APP: readonly string[] = [
  'DropdownMenuContent',
  'DropdownMenuLabel',
  'DropdownMenuRadioGroup',
  'DropdownMenuRadioItem',
  'DropdownMenuSeparator',
];

/** The page the test renders: one landmark, one labelled region per specimen. */
export function Gallery(): ReactNode {
  return (
    <main className="flex flex-col gap-4 bg-background p-6 font-sans text-foreground">
      <h1 className="text-xl font-semibold">Components</h1>
      {SPECIMENS.map((specimen) => (
        <section key={specimen.id} aria-label={specimen.id} data-specimen={specimen.id}>
          {specimen.element}
        </section>
      ))}
    </main>
  );
}
