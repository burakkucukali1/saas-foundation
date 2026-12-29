# 0043. Dark and light mode

- Status: Accepted
- Date: 2026-12-29
- Amends: docs/adr/0016 (the CSP nonce also reaches next-themes), docs/adr/0041 (the theme file had no dark set), docs/adr/0042 (the theme menu in both headers)
- Amended by: docs/adr/0046 (without JavaScript the pages follow the system's colour scheme, and the theme button is not shown; the login page follows the system too), docs/adr/0047 (`pnpm ui:test` checks an open menu with both themes)

## Context

The theme file (ADR 0016, 0041) had one colour set, and the `dark` variant only kept shadcn/ui's `dark:` classes from following the system setting by themselves. Viewers expect a light, a dark and a "same as my device" mode that they can pick, that is kept, and that shows from the first paint, with no flash of the other mode.

What we checked in the current documentation:

- ui.shadcn.com, dark mode for Next.js: install `next-themes`, wrap it in a client `ThemeProvider`, use it in the root layout with `attribute="class"`, `defaultTheme="system"`, `enableSystem` and `disableTransitionOnChange`, and put `suppressHydrationWarning` on `<html>`. The guide's mode toggle is a DropdownMenu with Light, Dark and System. Its exact code was not readable in our fetch, so the toggle here is composed from the same parts (unverified against that code).
- The next-themes README and its 0.4.6 source:
  - `nonce` goes on the inline script while rendering on the server, and on the style element it adds to stop transitions;
  - `storageKey` is `theme` (localStorage);
  - `enableColorScheme` sets `color-scheme` on `<html>` through the CSSOM, which the Content-Security-Policy does not restrict.

## Decision

**A dark set in the theme file.** `tokens.json` gains `colorDark`, with the same keys as `color` and the same schema (lowercase `#rrggbb`).

- `themeCss` writes it as `.dark { --background: …; … }` after `:root`.
- The `@theme inline` classes point at the variables (`bg-primary` is `var(--primary)`), so every class follows `.dark` without a class of its own.
- No stylesheet in `packages/ui/src` declares colours (ADR 0041); the dark values come only from the file.
- The default dark set is zinc greys with a lighter blue as primary. Its pairs pass WCAG AA, including the ones shadcn's `dark:` classes make: text on `destructive/60`, and an outline button on `input/30`.

**next-themes, as shadcn's guide sets it up** (0.4.6, pinned):

- The root layout uses next-themes' `ThemeProvider` directly. The guide wraps it in a client component of its own, but the package is a client module already (`"use client"` in 0.4.6), so the wrapper would only pass props on.
- The layout passes `attribute="class"`, `defaultTheme="system"`, `enableSystem`, `disableTransitionOnChange`, and the request's CSP nonce. `<html>` has `suppressHydrationWarning`.
- The nonce comes from `x-nonce`, which the proxy sets. The proxy skips prefetches, and there the header is whatever the client sent. So `requestNonce` (`src/lib/request-nonce.ts`) takes it only in the proxy's shape: 16 bytes in base64.
- Its inline script runs at the start of `<body>`, before the page's content. It sets `dark` from the stored choice, or from `prefers-color-scheme` for System, so the first paint is already in the right mode.
- The choice is kept in the browser's localStorage, not in a cookie: the server never needs it, and the page renders the same for every viewer.

**The toggle** (`_shell/theme-toggle.tsx`) sits in the header of both layouts, next to the language switch.

- It is shadcn/ui's DropdownMenu: a ghost icon button, with a sun in light mode and a moon in dark mode (lucide, by CSS, so the server renders it the same) and the label "Theme".
- The menu holds a label and a radio group: Light, Dark, System. Screen readers hear which is chosen (`menuitemradio`, `aria-checked`).
- Radix gives it the keyboard: Enter opens it and focuses the first item, the arrow keys move, Enter picks, Escape closes, and focus returns to the button.
- `modal={false}`: a modal menu locks scrolling with a style element of its own, which carries no nonce, and the CSP refuses it.

**DropdownMenu in `packages/ui`**, added with `shadcn@4.24.1 add dropdown-menu`. It is adapted as ADR 0041 asks:

- The CLI ran only once the package's `hooks` alias resolved, so `./hooks/*` was in `exports` for the run and was then removed. The package has no hooks.
- `cn` is `../lib/utils.ts`; the CLI had added an npm package named `cn` instead, which was removed.
- `min-w-[8rem]` is `min-w-32`, and there are no shadows (the theme has no shadow token).
- The two classes that read Radix's runtime variables (`max-h-(--radix-…)`, `origin-(--radix-…)`) are gone, because the theme rule refuses arbitrary values. The menus are short, and they zoom in from their centre.
- The index exports the parts the app uses: the menu, its trigger and content, a label, a radio group and its items, and a separator.

**The Keycloak login page keeps its one look, the light one.** `keycloakLoginCss` reads only the light colours, so its committed stylesheet does not change, and a test holds it to that. Keycloak's page cannot read the app's localStorage choice. (Since ADR 0046 it follows the system's colour scheme.)

Rejected:

- A cookie for the choice. The server would have to render the class itself, and next-themes would then fight it.
- `prefers-color-scheme` media queries in the generated CSS for viewers without JavaScript. shadcn's `dark:` classes follow the `dark` class only (ADR 0041), so the page would be half dark. (ADR 0046 adopts the queries, with a `dark` variant that follows them too.)
- shadcn's ModeToggle with plain items. A radio group says which mode is on.

## Consequences

- A product changes both colour sets in `tokens.json`. `pnpm ui:test` checks every component against each set in its mode, then the fixture theme's, and runs axe in both modes.
- Without JavaScript the page is in light mode, and the toggle does nothing. (Since ADR 0046 it follows the system, and the toggle is not shown.)
- The nonce reaches the browser in the page's React data (next-themes needs it on the client for its style element). It is the request's own, so it is no use for another response, as long as every page renders per request. The root layout reads the request headers, so none is static. A page that a CDN or a cache serves to many viewers would share one nonce, and must not get one.
- A menu's content renders only in the browser, into a portal, so the static gallery of `pnpm ui:test` cannot show it. `apps/web/e2e/theme.spec.ts` checks it instead: its colours in both modes, and axe on the open menu. axe's `region` rule is left out for the menu, which a portal puts outside the landmarks. (Since ADR 0047 `pnpm ui:test` also renders an open menu in the browser and checks it with both themes, the fixture theme included.)
- Verified by:
  - `packages/design-tokens/test/*.test.ts`: the `.dark` block, the schema of `colorDark`, no dark value in `@theme inline`, and the login stylesheet unchanged by the dark set (since ADR 0046 it takes the dark set on a dark system);
  - `packages/ui/test-browser/theme.spec.tsx`: the components in both modes, with both themes; axe in both modes;
  - `apps/web/test/request-checks.test.ts`: `requestNonce` takes the proxy's nonces and refuses anything else;
  - `apps/web/e2e/theme.spec.ts`:
    - a dark device gets dark before the header is parsed, and a light page is never dark at all (no flash either way);
    - a choice applies at once, survives a reload and follows into the app area;
    - System follows the device, also when the device changes with the page open;
    - a chosen Light wins over a dark device;
    - the button's icon follows the mode;
    - the menu works from the keyboard, says its choice, highlights its items in the dark colours, and speaks German;
    - no console errors from the app's pages: no CSP violations (which do appear when the nonce is left out), no hydration mismatches.
