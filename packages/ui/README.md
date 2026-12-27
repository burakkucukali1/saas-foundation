# @workspace/ui

Components in the style of shadcn/ui, owned here, built on Tailwind CSS v4 (docs/adr/0016): `Button`, `Card` (`CardHeader`, `CardTitle`, `CardDescription`, `CardContent`), `Label`, `Input`, `Select`, `Checkbox`, `Alert`, `Badge`, the page frame (`Header`, `Sidebar`, `SidebarHeading`, `NavLink`, `SkipLink`; docs/adr/0025), and `cn`.

- Styles come only from token classes (`bg-primary`, `rounded-md`, `text-sm`). The lint rule `theme/no-literal-styles` refuses literal colors and lengths, arbitrary values, palette classes and inline styles in `src/`.
- An app collects the classes with `@source` on this package's `src/` (see `apps/web/src/app/globals.css`).
- `pnpm ui:test` (Chromium): every component, rendered with the default theme and with `test-browser/fixture-theme.json`, has exactly each theme's values; the sources and the markup do not change between the runs; axe finds no violations. A new component goes into `test-browser/gallery.tsx` with the styles it must take from the theme; the test fails when an export is missing there.
