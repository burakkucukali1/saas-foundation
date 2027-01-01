# 0041. shadcn/ui components, themed from the theme file

- Status: Accepted
- Date: 2026-12-29
- Amends: docs/adr/0016 (the frontend foundation), docs/adr/0025 (the page frame)
- Amended by: docs/adr/0043 (dark and light mode), docs/adr/0044 (the language switcher is a menu; its NativeSelect form stays for browsers without JavaScript), docs/adr/0046 (the `dark` variant also follows a dark system under a root without `.light`), docs/adr/0049 (Sonner, whose own `<style>` element is allowed by its hash; the colours `success` and `warning`), docs/adr/0051 (the frame is shadcn's `Sidebar` after all, adapted), docs/adr/0052 (shadcn/ui's `Dialog`), docs/adr/0054 (parts of shadcn/ui's `Field`), [0060](0060-role-names-and-permission-labels-in-every-language.md) (shadcn's `Tabs`, and two more style attributes in the policy)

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
- The CLI runs in `packages/ui` only. `apps/web/components.json` exists for the monorepo setup, which points the app's components at `@workspace/ui`; its own `@/…` aliases are not resolvable (the app has no `paths`), and the app keeps no components of its own.
- `tw-animate-css` is part of shadcn's Tailwind v4 setup. No component uses its classes yet; the menus and overlays the next stages add do (a likely change). It is a dependency of `@workspace/ui`, because an app's stylesheet imports it through `styles/globals.css`.
- Dependencies, pinned, each older than `minimumReleaseAge`: `radix-ui` 1.10.0 (1.10.1 was too new), `class-variance-authority` 0.7.1, `clsx` 2.1.1, `tailwind-merge` 3.7.3, `lucide-react` 1.96.0, `tw-animate-css` 1.5.0.

**Components.** `Button`, `Card`, `Alert`, `Badge`, `Input`, `Label`, `Checkbox` (Radix), `NativeSelect` come from the registry: the ones the app uses. A registry file is kept whole, so `CardAction`, `CardFooter` and `NativeSelectOptGroup` come with it. The old `Select` becomes `NativeSelect`: a real `<select>`, so the language and tenant switchers still work without JavaScript. (The language switcher is a menu since [0044](0044-language-menu.md); its `NativeSelect` form remains for browsers without JavaScript. The tenant switcher's select navigates with a script, so it did not work without one; since [0046](0046-the-system-colour-scheme-without-javascript.md) its tenants are links there.) Our changes to the registry's code:

- **Tokens only.** No shadow token exists, so `shadow-*` classes go. Arbitrary values become token classes or Tailwind's own utilities (`ring-[3px]` → `ring-3`). `tracking-*` and `leading-relaxed` go: the theme has no such tokens.
- **Semantics.** `CardTitle` is an `h2`, not a `div`, so every card names a section and the axe check `heading-order` holds. `Button` defaults to `type="button"` unless `asChild`. `Alert` is a `status`, and an `alert` when destructive.
- **The page frame** (`Header`, `Sidebar`, `SidebarHeading`, `NavLink`, `SkipLink`, `src/components/app-frame.tsx`) is composed from `buttonVariants`. It is not shadcn's `Sidebar`. That component (checked with `shadcn view sidebar`, 4.24.1):
  - sets `--sidebar-width` in a `style` attribute, which the policy refuses;
  - uses arbitrary `calc()` widths;
  - writes its own cookie.

  Whether the frame changes when public pages lose the sidebar is left to the stage that does that. Its names `Sidebar` and `SidebarHeading` would clash with shadcn's `Sidebar` if a product added that one; that stage decides the names too.

**The theme file generates shadcn's variables.**

- The colour keys of `tokens.json` are shadcn's names: `surface` became `card` (plus `popover`), `danger` became `destructive`, and `secondary`, `accent`, `destructive-foreground` are new. `radius` gains `xl`, `text` gains `xs`.
- `themeCss` writes `:root { --background: #…; … }` and `@theme inline { --*: initial; --color-background: var(--background); …; other tokens as values }`. So shadcn's classes (`bg-background`, `ring-ring/50`) and its CSS variables both come from the file. Colours stay `#rrggbb`: the schema refuses anything that could inject CSS.
- The Keycloak stylesheet uses the same variables, renamed (`--color-card`, `--color-destructive`), with the same values. `pnpm keycloak:theme` regenerated it.
- No stylesheet in `packages/ui/src` declares variables or values. `shadcn add` writes a registry item's `cssVars` (sidebar, chart) into `styles/globals.css` as literal colours; they become keys of `tokens.json` instead, and `packages/ui/test/stylesheets.test.ts` fails until they do.
- The theme file has no dark set. The `dark` variant (`.dark *`) only keeps the registry's `dark:` classes from following the system setting by themselves; a dark set, when it comes, is generated from the file like the rest. (Amended by [0043](0043-dark-and-light-mode.md): `colorDark`, written to `.dark`.)

**The lint rule allows arbitrary variants.** `theme/no-literal-styles` now reads a class as variants and a utility, keeping track of brackets. Variants such as `has-[>svg]:`, `[&_svg]:` and `data-[state=open]:` only choose an element, so they are allowed. The utility after the last variant must still be a token class. Literal colours and lengths are refused anywhere, so `ring-[3px]` and `max-[600px]:` still fail. Variants that carry a value are refused too: arbitrary breakpoints (`max-[var(--bp)]:`, `@min-[…]:`) and feature queries (`supports-[…]:`).

**One style attribute is allowed, by its hash.**

- Radix renders a hidden `<input>` next to `Checkbox`, so a form posts the value. It carries `style="position:absolute;pointer-events:none;opacity:0;margin:0;transform:translateX(-100%)"`.
- Under the policy the browser refused it (the e2e tests reported the violations). Without its style, the input would be in the layout and visible.
- The production policy now adds `style-src-attr 'unsafe-hashes' 'sha256-2cnE…'`: that exact attribute and nothing else. `style-src` is unchanged, so `<style>` elements still need the nonce.
- `next dev` already allows inline styles.

## Consequences

- Products add components with `pnpm dlx shadcn@4.24.1 add <name>` in `packages/ui`. They then fix the `cn` import, replace any arbitrary values or shadows with tokens, and turn its `cssVars` into keys of `tokens.json`. Lint, `packages/ui`'s unit tests and `pnpm ui:test` refuse what was missed.
- A Radix update that changes the hidden input's style fails `apps/web/test/csp-styles.test.tsx`, which renders the checkbox in a form and hashes its style attribute. The e2e tests that collect CSP violations name the new hash too. Put it in `apps/web/src/server/csp.ts`.
- Browsers without `style-src-attr` (CSP Level 3) fall back to `style-src` and refuse the attribute, so the hidden input shows next to each checkbox. This affects display only, not security (not checked here in other browsers than Chromium: unverified).
- An injected element could carry that exact style (invisible, click-through). That needs an HTML injection first, which the policy otherwise contains.
- Colour tokens have new names. A product that already renamed classes in its own code follows the rename (`bg-surface` → `bg-card`, `text-danger` → `text-destructive`).
- Verified by:
  - `pnpm ui:test`: every component, with the theme file and a fixture theme whose colours are all distinct, takes exactly each theme's values, and axe passes in both;
  - `packages/ui/test/semantics.test.tsx`: `Button`'s default type, `CardTitle` as `h2`, `Alert`'s roles;
  - `packages/ui/test/stylesheets.test.ts`: no literal values or own variables in the package's CSS;
  - `packages/design-tokens/test/tokens.test.ts`: the `:root` variables, the `@theme inline` mapping, and the Keycloak stylesheet being up to date;
  - `tooling/eslint-config/test/theme-rule.test.js`: the variants shadcn's components use are allowed; arbitrary utilities and value-carrying variants are refused;
  - `apps/web/test/request-checks.test.ts`: the hash is the SHA-256 of that style, style elements still need the nonce, and `next dev` has no `style-src-attr`;
  - `apps/web/test/csp-styles.test.tsx`: the checkbox in a form renders exactly that one style attribute;
  - `pnpm web:e2e`: no CSP violations, axe on every page.
