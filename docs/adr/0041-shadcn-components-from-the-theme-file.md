# 0041. shadcn/ui components, themed from the theme file

- Status: Accepted
- Date: 2026-12-29
- Amends: docs/adr/0016 (the frontend foundation), docs/adr/0025 (the page frame)

## Context

`@workspace/ui` held hand-written components "in the style of shadcn/ui", without Radix or a class-merging library (ADR 0016). From now on the foundation uses only shadcn/ui components, installed with the official CLI. Products copy the foundation, and they get the components and the registry that shadcn's documentation describes.

Two things must hold as before:

- `packages/design-tokens/tokens.json` stays the only source of the theme, including the Keycloak login page (ADR 0026);
- the Content-Security-Policy keeps refusing inline styles (ADR 0016).

What we checked in the current documentation (ui.shadcn.com: installation for Next.js, monorepo, Tailwind v4, theming, dark mode):

- the monorepo setup has a `components.json` in the app and in the UI package;
- with Tailwind v4, `tailwind.config` is empty, colours are CSS variables in `:root` (and `.dark`), and `@theme inline` maps them to `--color-*`;
- the variable names are `background`, `foreground`, `card`, `popover`, `primary`, `secondary`, `muted`, `accent`, `destructive` (each with `-foreground`, except `destructive` in the docs), `border`, `input`, `ring`, `radius`, plus chart and sidebar variables.

The docs name React 19 and Tailwind v4, not Next.js 16 itself. That the CLI's output works with Next.js 16.5 is shown by our own checks, not by the docs.

## Decision

**The CLI and its files.**

- `shadcn` 4.24.1, run with `pnpm dlx`. `packages/ui/components.json` and `apps/web/components.json`: style `new-york`, base colour `neutral`, icons `lucide`, CSS `packages/ui/src/styles/globals.css`, aliases `@workspace/ui/components`, `@workspace/ui/lib/utils`.
- Components live in `packages/ui/src/components/`, `cn` in `src/lib/utils.ts` (clsx and tailwind-merge), and the base layer in `src/styles/globals.css` (`tw-animate-css`, the `dark` variant, shadcn's `@layer base`). The package exports `./components/*`, `./lib/*` and `./styles/*`, and its index re-exports them.
- The CLI wrote `import { cn } from "cn"` and added the `cn` and `radix-ui` packages to the app. We point the imports at `../lib/utils.ts` and keep the dependencies in `@workspace/ui` only.
- Dependencies, pinned, each older than `minimumReleaseAge`: `radix-ui` 1.10.0 (1.10.1 was too new), `class-variance-authority` 0.7.1, `clsx` 2.1.1, `tailwind-merge` 3.7.3, `lucide-react` 1.96.0, `tw-animate-css` 1.5.0.

**Components.** `Button`, `Card`, `Alert`, `Badge`, `Input`, `Label`, `Checkbox` (Radix), `NativeSelect`, `Separator` come from the registry. The old `Select` becomes `NativeSelect`: a real `<select>`, so the language and tenant switchers still work without JavaScript. Our changes to the registry's code:

- **Tokens only.** No shadow token exists, so `shadow-*` classes go. Arbitrary values become token classes or Tailwind's own utilities (`ring-[3px]` → `ring-3`). `tracking-*` and `leading-relaxed` go: the theme has no such tokens.
- **Semantics.** `CardTitle` is an `h2`, not a `div`, so every card names a section and the axe check `heading-order` holds. `Button` defaults to `type="button"` unless `asChild`. `Alert` is a `status`, and an `alert` when destructive.
- **The page frame** (`Header`, `Sidebar`, `SidebarHeading`, `NavLink`, `SkipLink`, `src/components/app-frame.tsx`) is composed from `buttonVariants`. It is not shadcn's `Sidebar`. That component (checked with `shadcn view sidebar`, 4.24.1):
  - sets `--sidebar-width` in a `style` attribute, which the policy refuses;
  - uses arbitrary `calc()` widths;
  - writes its own cookie.

  Whether the frame changes when public pages lose the sidebar is left to the stage that does that.

**The theme file generates shadcn's variables.**

- The colour keys of `tokens.json` are shadcn's names: `surface` became `card` (plus `popover`), `danger` became `destructive`, and `secondary`, `accent`, `destructive-foreground` are new. `radius` gains `xl`, `text` gains `xs`.
- `themeCss` writes `:root { --background: #…; … }` and `@theme inline { --*: initial; --color-background: var(--background); …; other tokens as values }`. So shadcn's classes (`bg-background`, `ring-ring/50`) and its CSS variables both come from the file. Colours stay `#rrggbb`: the schema refuses anything that could inject CSS.
- The Keycloak stylesheet uses the same variables, renamed (`--color-card`, `--color-destructive`), with the same values. `pnpm keycloak:theme` regenerated it.

**The lint rule allows arbitrary variants.** `theme/no-literal-styles` now reads a class as variants and a utility, keeping track of brackets. Variants such as `has-[>svg]:`, `[&_svg]:` and `data-[state=open]:` only choose an element, so they are allowed. The utility after the last variant must still be a token class. Literal colours and lengths are refused anywhere, so `ring-[3px]` and `max-[600px]:` still fail.

**One style attribute is allowed, by its hash.**

- Radix renders a hidden `<input>` next to `Checkbox`, so a form posts the value. It carries `style="position:absolute;pointer-events:none;opacity:0;margin:0;transform:translateX(-100%)"`.
- Under the policy the browser refused it (the e2e tests reported the violations). Without its style, the input would be in the layout and visible.
- The production policy now adds `style-src-attr 'unsafe-hashes' 'sha256-2cnE…'`: that exact attribute and nothing else. `style-src` is unchanged, so `<style>` elements still need the nonce.
- `next dev` already allows inline styles.

## Consequences

- Products add components with `pnpm dlx shadcn@4.24.1 add <name>` in `packages/ui`. They then fix the `cn` import and replace any arbitrary values or shadows with tokens. Lint and `pnpm ui:test` refuse what was missed.
- A Radix update that changes the hidden input's style fails the e2e tests that collect CSP violations; their message names the new hash to put in `apps/web/src/server/csp.ts`.
- Colour tokens have new names. A product that already renamed classes in its own code follows the rename (`bg-surface` → `bg-card`, `text-danger` → `text-destructive`).
- Verified by:
  - `pnpm ui:test`: every component, with the theme file and a fixture theme, takes exactly each theme's values, and axe passes in both;
  - `packages/design-tokens/test/tokens.test.ts`: the `:root` variables, the `@theme inline` mapping, and the Keycloak stylesheet being up to date;
  - `tooling/eslint-config/test/theme-rule.test.js`: allowed variants, refused utilities;
  - `apps/web/test/request-checks.test.ts`: the hash is the SHA-256 of that style;
  - `pnpm web:e2e`: no CSP violations, axe on every page.
