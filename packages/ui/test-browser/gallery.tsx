import type { Tokens } from '@workspace/design-tokens';
import type { ReactNode } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Checkbox,
  Header,
  Input,
  Label,
  NavLink,
  Select,
  Sidebar,
  SidebarHeading,
  SkipLink,
} from '../src/index.ts';

// Every component of the package, with the computed styles each one must take from the theme file.
// The theme test renders this page once per theme file and compares each style with that file.

/** A CSS property and the theme value it must have. */
export interface Expectation {
  readonly property:
    | 'accent-color'
    | 'background-color'
    | 'color'
    | 'border-top-color'
    | 'border-top-left-radius'
    | 'font-size'
    | 'font-weight'
    | 'font-family'
    | 'height'
    | 'padding-left';
  readonly value: (tokens: Tokens) => string;
}

export interface Specimen {
  /** The component names this specimen covers, as index.ts exports them. */
  readonly components: readonly string[];
  readonly id: string;
  readonly element: ReactNode;
  readonly expect: readonly Expectation[];
}

const times = (length: string, factor: number): string =>
  `${String(Number.parseFloat(length) * factor)}rem`;

export const SPECIMENS: readonly Specimen[] = [
  {
    components: ['Button'],
    id: 'button-primary',
    element: <Button>Save</Button>,
    expect: [
      { property: 'background-color', value: (t) => t.color.primary },
      { property: 'color', value: (t) => t.color['primary-foreground'] },
      { property: 'border-top-left-radius', value: (t) => t.radius.md },
      { property: 'font-size', value: (t) => t.text.base.size },
      { property: 'font-weight', value: (t) => t.fontWeight.medium },
      { property: 'font-family', value: (t) => t.font.sans },
      { property: 'height', value: (t) => times(t.spacing, 10) },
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
      { property: 'background-color', value: (t) => t.color.surface },
      { property: 'border-top-color', value: (t) => t.color.border },
      { property: 'font-size', value: (t) => t.text.sm.size },
      { property: 'height', value: (t) => times(t.spacing, 8) },
    ],
  },
  {
    components: ['Button'],
    id: 'button-danger',
    element: <Button variant="danger">Delete</Button>,
    expect: [
      { property: 'background-color', value: (t) => t.color.danger },
      { property: 'color', value: (t) => t.color['danger-foreground'] },
    ],
  },
  {
    components: ['Card', 'CardHeader', 'CardTitle', 'CardDescription', 'CardContent'],
    id: 'card',
    element: (
      <Card>
        <CardHeader>
          <CardTitle>Workspace</CardTitle>
          <CardDescription>Shared by the team.</CardDescription>
        </CardHeader>
        <CardContent>Three people work here.</CardContent>
      </Card>
    ),
    expect: [
      { property: 'background-color', value: (t) => t.color.surface },
      { property: 'color', value: (t) => t.color['surface-foreground'] },
      { property: 'border-top-color', value: (t) => t.color.border },
      { property: 'border-top-left-radius', value: (t) => t.radius.lg },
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
    expect: [
      { property: 'font-size', value: (t) => t.text.lg.size },
      { property: 'font-weight', value: (t) => t.fontWeight.semibold },
    ],
  },
  {
    components: ['Label'],
    id: 'label',
    element: <Label htmlFor="specimen-name">Name</Label>,
    expect: [
      { property: 'color', value: (t) => t.color.foreground },
      { property: 'font-weight', value: (t) => t.fontWeight.medium },
    ],
  },
  {
    components: ['Input'],
    id: 'input',
    element: <Input id="specimen-name" defaultValue="North team" />,
    expect: [
      { property: 'border-top-color', value: (t) => t.color.input },
      { property: 'background-color', value: (t) => t.color.background },
      { property: 'border-top-left-radius', value: (t) => t.radius.md },
      { property: 'font-size', value: (t) => t.text.base.size },
      { property: 'height', value: (t) => times(t.spacing, 10) },
    ],
  },
  {
    components: ['Select'],
    id: 'select',
    element: (
      <Select aria-label="Workspace" defaultValue="north">
        <option value="north">North</option>
        <option value="south">South</option>
      </Select>
    ),
    expect: [
      { property: 'border-top-color', value: (t) => t.color.input },
      { property: 'color', value: (t) => t.color.foreground },
    ],
  },
  {
    components: ['Checkbox'],
    id: 'checkbox',
    element: <Checkbox aria-label="Can read items" defaultChecked />,
    expect: [
      { property: 'accent-color', value: (t) => t.color.primary },
      { property: 'height', value: (t) => times(t.spacing, 4) },
    ],
  },
  {
    components: ['Alert'],
    id: 'alert-danger',
    element: <Alert variant="danger">The role could not be saved.</Alert>,
    expect: [
      { property: 'color', value: (t) => t.color.danger },
      { property: 'border-top-color', value: (t) => t.color.danger },
    ],
  },
  {
    components: ['Alert'],
    id: 'alert-info',
    element: <Alert>Saved.</Alert>,
    expect: [{ property: 'background-color', value: (t) => t.color.muted }],
  },
  {
    components: ['Badge'],
    id: 'badge',
    element: <Badge>Owner</Badge>,
    expect: [
      { property: 'background-color', value: (t) => t.color.muted },
      { property: 'color', value: (t) => t.color['muted-foreground'] },
      { property: 'border-top-left-radius', value: (t) => t.radius.sm },
    ],
  },
  {
    components: ['Header'],
    id: 'header',
    element: <Header>North team</Header>,
    expect: [
      { property: 'background-color', value: (t) => t.color.surface },
      { property: 'color', value: (t) => t.color['surface-foreground'] },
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
