import type { Tokens } from '@workspace/design-tokens';
import { Inbox } from 'lucide-react';
import type { ReactNode } from 'react';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Avatar,
  AvatarFallback,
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
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Header,
  Field,
  FieldDescription,
  FieldError,
  Input,
  Label,
  NativeSelect,
  NativeSelectOptGroup,
  NativeSelectOption,
  SkipLink,
  Separator,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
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
    | 'border-left-color'
    | 'border-top-left-radius'
    | 'font-size'
    | 'font-weight'
    | 'font-family'
    | 'height'
    | 'padding-left'
    | 'row-gap';
  /** The value in light mode; in dark mode the same, from the dark colours (docs/adr/0043). */
  readonly value: (tokens: Tokens) => string;
  /** Where a `dark:` class gives a component another value, the value in dark mode. */
  readonly dark?: (tokens: Tokens) => string;
}

/** Tailwind's opacity modifier, as it writes `bg-input/30`. */
export const faded = (color: string, percent: number): string =>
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
  /** The test brings the element into this state first; its styles may fade in. */
  readonly state?: 'hover' | 'focus';
  readonly expect: readonly Expectation[];
}

/** A number of the theme's spacing steps. */
export const times = (length: string, factor: number): string =>
  `${String(Number.parseFloat(length) * factor)}rem`;

const tabs = (
  <Tabs defaultValue="one">
    <TabsList aria-label="Parts">
      <TabsTrigger value="one">One</TabsTrigger>
      <TabsTrigger value="two">Two</TabsTrigger>
    </TabsList>
    <TabsContent value="one">The first part</TabsContent>
    <TabsContent value="two">The second part</TabsContent>
  </Tabs>
);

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
    components: ['Field'],
    id: 'field',
    element: (
      <Field>
        <Label htmlFor="specimen-role">Role</Label>
        <NativeSelect id="specimen-role" defaultValue="owner">
          <NativeSelectOption value="owner">owner</NativeSelectOption>
        </NativeSelect>
      </Field>
    ),
    expect: [{ property: 'row-gap', value: (t) => times(t.spacing, 2) }],
  },
  {
    components: ['FieldDescription'],
    id: 'field-description',
    element: <FieldDescription>Lowercase letters only.</FieldDescription>,
    expect: [
      { property: 'color', value: (t) => t.color['muted-foreground'] },
      { property: 'font-size', value: (t) => t.text.sm.size },
    ],
  },
  {
    components: ['FieldError'],
    id: 'field-error',
    element: <FieldError>This name is taken.</FieldError>,
    expect: [
      { property: 'color', value: (t) => t.color.destructive },
      { property: 'font-size', value: (t) => t.text.sm.size },
    ],
  },
  {
    components: ['Badge'],
    id: 'badge-destructive',
    element: <Badge variant="destructive">Payment overdue</Badge>,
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
    components: ['Checkbox'],
    id: 'checkbox-unchecked',
    element: <Checkbox aria-label="Can change items" />,
    expect: [
      { property: 'border-top-color', value: (t) => t.color.input },
      { property: 'border-top-left-radius', value: (t) => t.radius.sm },
    ],
  },
  {
    components: ['NativeSelect'],
    id: 'native-select-small',
    element: (
      <NativeSelect aria-label="Language" size="sm" defaultValue="en">
        <NativeSelectOption value="en">English</NativeSelectOption>
      </NativeSelect>
    ),
    target: 'select',
    expect: [{ property: 'height', value: (t) => times(t.spacing, 8) }],
  },
  {
    components: ['Input'],
    id: 'input-focused',
    element: <Input aria-label="Workspace name" />,
    state: 'focus',
    expect: [{ property: 'border-top-color', value: (t) => t.color.ring }],
  },
  {
    components: ['Checkbox'],
    id: 'checkbox-focused',
    element: <Checkbox aria-label="Can delete items" />,
    state: 'focus',
    expect: [{ property: 'border-top-color', value: (t) => t.color.ring }],
  },
  {
    components: ['Button'],
    id: 'button-focused',
    element: <Button variant="outline">Focused</Button>,
    state: 'focus',
    expect: [
      {
        property: 'border-top-color',
        value: (t) => t.color.ring,
        // shadcn/ui's `dark:border-input` wins over the focus there; the ring still shows it.
        dark: (t) => t.color.input,
      },
    ],
  },
  {
    components: ['Button'],
    id: 'button-hovered',
    element: <Button>Hovered</Button>,
    state: 'hover',
    expect: [{ property: 'background-color', value: (t) => faded(t.color.primary, 90) }],
  },
  {
    components: ['Button'],
    id: 'button-ghost-hovered',
    element: <Button variant="ghost">Hovered too</Button>,
    state: 'hover',
    expect: [
      {
        property: 'background-color',
        value: (t) => t.color.accent,
        dark: (t) => faded(t.color.accent, 50),
      },
      { property: 'color', value: (t) => t.color['accent-foreground'] },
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
    components: ['Avatar', 'AvatarFallback'],
    id: 'avatar',
    target: '[data-slot="avatar-fallback"]',
    element: (
      <Avatar>
        <AvatarFallback>AE</AvatarFallback>
      </Avatar>
    ),
    expect: [
      { property: 'background-color', value: (t) => t.color.primary },
      { property: 'color', value: (t) => t.color['primary-foreground'] },
      { property: 'font-size', value: (t) => t.text.xs.size },
      { property: 'height', value: (t) => times(t.spacing, 8) },
    ],
  },
  {
    components: ['Avatar'],
    id: 'avatar-square',
    element: (
      <Avatar square>
        <AvatarFallback>N</AvatarFallback>
      </Avatar>
    ),
    expect: [{ property: 'border-top-left-radius', value: (t) => t.radius.md }],
  },
  {
    components: ['Empty', 'EmptyHeader', 'EmptyMedia', 'EmptyTitle', 'EmptyDescription'],
    id: 'empty',
    element: (
      <Empty>
        <EmptyHeader>
          <EmptyMedia>
            <Inbox aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>Nothing here yet</EmptyTitle>
          <EmptyDescription>What you add shows here.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    ),
    expect: [
      { property: 'border-top-color', value: (t) => t.color.border },
      { property: 'border-top-left-radius', value: (t) => t.radius.lg },
    ],
  },
  {
    components: ['EmptyMedia'],
    id: 'empty-media',
    element: (
      <EmptyMedia>
        <Inbox aria-hidden="true" />
      </EmptyMedia>
    ),
    expect: [
      { property: 'background-color', value: (t) => t.color.muted },
      { property: 'color', value: (t) => t.color.foreground },
    ],
  },
  {
    components: ['EmptyTitle'],
    id: 'empty-title',
    element: <EmptyTitle>Nothing here yet</EmptyTitle>,
    expect: [
      { property: 'font-size', value: (t) => t.text.lg.size },
      { property: 'font-weight', value: (t) => t.fontWeight.medium },
    ],
  },
  {
    components: ['EmptyDescription'],
    id: 'empty-description',
    element: <EmptyDescription>What you add shows here.</EmptyDescription>,
    expect: [
      { property: 'color', value: (t) => t.color['muted-foreground'] },
      { property: 'font-size', value: (t) => t.text.sm.size },
    ],
  },
  {
    components: ['Separator'],
    id: 'separator',
    element: <Separator />,
    expect: [{ property: 'background-color', value: (t) => t.color.border }],
  },
  {
    components: ['Tabs', 'TabsContent'],
    id: 'tabs',
    element: tabs,
    expect: [{ property: 'row-gap', value: (t) => times(t.spacing, 2) }],
  },
  {
    components: ['TabsList'],
    id: 'tabs-list',
    element: tabs,
    target: '[data-slot="tabs-list"]',
    expect: [
      { property: 'background-color', value: (t) => t.color.muted },
      { property: 'border-top-left-radius', value: (t) => t.radius.lg },
      { property: 'height', value: (t) => times(t.spacing, 9) },
    ],
  },
  {
    components: ['TabsTrigger'],
    id: 'tabs-trigger-selected',
    element: tabs,
    target: '[data-slot="tabs-trigger"][data-state="active"]',
    expect: [
      {
        property: 'background-color',
        value: (t) => t.color.background,
        dark: (t) => faded(t.color.input, 30),
      },
      { property: 'color', value: (t) => t.color.foreground },
      { property: 'font-size', value: (t) => t.text.sm.size },
    ],
  },
  {
    components: ['TabsTrigger'],
    id: 'tabs-trigger',
    element: tabs,
    target: '[data-slot="tabs-trigger"][data-state="inactive"]',
    expect: [
      {
        property: 'color',
        value: (t) => faded(t.color.foreground, 80),
        dark: (t) => t.color['muted-foreground'],
      },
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
