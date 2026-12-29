# @workspace/ui

shadcn/ui components, installed with the shadcn CLI (`components.json`) and themed only from the theme file (docs/adr/0041), on Tailwind CSS v4 (docs/adr/0016):

- `src/components/`: `Button`, `Card` (`CardHeader`, `CardTitle`, `CardDescription`, `CardAction`, `CardContent`, `CardFooter`), `Alert`, `Badge`, `Input`, `Label`, `Checkbox`, `NativeSelect` (`NativeSelectOption`, `NativeSelectOptGroup`), `DropdownMenu` (the index exports `DropdownMenuTrigger`, `DropdownMenuContent`, `DropdownMenuLabel`, `DropdownMenuRadioGroup`, `DropdownMenuRadioItem`, `DropdownMenuSeparator`; docs/adr/0043), and the page frame composed from them (`Header`, `Sidebar`, `SidebarHeading`, `NavLink`, `SkipLink`; docs/adr/0025).
- `src/lib/utils.ts`: `cn` (clsx and tailwind-merge).
- `src/styles/globals.css`: shadcn's base layer, `tw-animate-css` and the `dark` variant: under `.dark`, and on a dark system under a root without `.light`, as the theme's dark colours are (docs/adr/0046). An app imports it after its generated `theme.css`.
- `Sidebar` collapses with the `hidden` class, not the attribute, so an app can still show it with a class (the web app does without JavaScript, `noscript:flex`).
- Imports: `@workspace/ui` (the index) or `@workspace/ui/components/<name>`.

Rules:

- Add a component with `pnpm dlx shadcn@4.24.1 add <name>` in this folder (not in the app). Then point its `cn` import at `../lib/utils.ts`, replace shadows and arbitrary values with token classes, and turn any `cssVars` the CLI wrote into `styles/globals.css` into keys of `tokens.json`; `test/stylesheets.test.ts` fails until you do. The CLI refuses to run unless its `hooks` alias resolves: add `"./hooks/*": "./src/hooks/*.ts"` to `exports` for the run and remove it afterwards. Also remove a `cn` package if the CLI adds one to `dependencies` (docs/adr/0043).
- Styles come only from token classes (`bg-primary`, `rounded-md`, `text-sm`). The lint rule `theme/no-literal-styles` refuses literal colors and lengths, arbitrary values, palette classes and inline styles in `src/`. Arbitrary variants (`[&_svg]:`, `data-[state=open]:`) are allowed.
- An app collects the classes with `@source` on this package's `src/` (see `apps/web/src/app/globals.css`).
- `pnpm ui:test` (Chromium): every component, rendered with the default theme and with `test-browser/fixture-theme.json`, in light and in dark mode (`class="light"` or `class="dark"` on `<html>`, also `light` on a dark system), and without a class on a light and a dark system (a page without JavaScript), has exactly each theme's values; the sources and the markup do not change between the runs; axe finds no violations. A new component goes into `test-browser/gallery.tsx` with the styles it must take from the theme (with a `dark` value where a `dark:` class changes one); the test fails when an export is missing there. A part that renders only in the browser, such as a menu's content, goes into `SHOWN_IN_THE_APP` and is checked by the web app's end-to-end tests.
