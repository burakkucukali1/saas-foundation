# 0046. Without JavaScript the pages follow the system's colour scheme, and controls that need a script are not shown

- Status: Accepted
- Date: 2026-12-29
- Amends: docs/adr/0025 (the sidebar without JavaScript; it collapses with a class), docs/adr/0026 (the login page follows the system's colour scheme), docs/adr/0041 (the `dark` variant; the tenant switcher without JavaScript), docs/adr/0043 (pages without JavaScript; the login page's one look), docs/adr/0044 (the menu's button without JavaScript)
- Amended by: docs/adr/0047 (the error page's retry button calls Next.js's `retry`), docs/adr/0051 (a collapsed sidebar is a rail of icons, not hidden; the user menu needs a script too)

## Context

ADR 0043 gave the app dark and light mode through next-themes, which puts a `light` or `dark` class on `<html>` with a script. Without JavaScript there was no class, so every page was light whatever the system's setting, and the header still showed the theme and language menu buttons and the sidebar's toggle, which do nothing without a script. ADR 0043 rejected `prefers-color-scheme` queries because shadcn's `dark:` classes followed the class only: the colours would turn dark and the `dark:` styles would not, a half-dark page.

Keycloak's login page cannot read the app's choice, which lives in the app's browser storage on another origin, so ADR 0043 kept it light.

## Decision

**The theme's dark set and shadcn's `dark:` variant follow one rule: dark under `.dark`, and, on a dark system, under a root without `.light`.**

- `themeCss` writes the dark colours a second time, inside `@media (prefers-color-scheme: dark)` on `:root:not(.light)`, after `.dark`. `color-scheme` goes with each set (light on `:root`, dark with both dark blocks), so the browser's own controls and scrollbars match.
- `packages/ui/src/styles/globals.css` defines `dark` as a variant with two branches: `&:is(.dark *)`, and `&:is(:root:not(.light) *)` inside the same media query.
- With JavaScript, next-themes always sets one of the two classes (System resolves to the system's), so a chosen Light wins over a dark system, for the colours and the `dark:` styles alike. Without JavaScript `<html>` has no class, so the page follows the system as a whole.

**A control that needs JavaScript is not shown without it.** Tailwind CSS's `noscript:` variant (`@media (scripting: none)`) hides:

- the theme menu's button: without a script nothing could store a choice, and the page follows the system;
- the language menu's button: the `<noscript>` form with a select and a button does the job (ADR 0044);
- the sidebar's toggle. The sidebar is then always shown (`noscript:flex`), even when this browser had collapsed it, so the navigation is never out of reach.
- the tenant switcher's select, which navigates with a script. Inside `<noscript>` the same tenants are links to their pages, the current one marked (`aria-current`);
- an error page's retry button, which calls Next.js's `reset` (`retry` since ADR 0047). Inside `<noscript>` a link loads the same page again.
- `Sidebar` (packages/ui) collapses with the `hidden` class instead of the `hidden` attribute. Tailwind's base styles hide `[hidden]` with `!important`, which no utility can undo. The class removes it from the tab order and the accessibility tree all the same. (Since docs/adr/0051 collapsed means icons, by the variant `rail:`, which does not apply without JavaScript.)
- since docs/adr/0051, the user menu's button. The name and the address stand there as text, and the sidebar signs out.

**The Keycloak login page follows the system's colour scheme.** `keycloakLoginCss` writes the dark colours inside `@media (prefers-color-scheme: dark)` on `:root`. PatternFly's text colour for light surfaces (`--pf-v5-global--Color--dark-100`, `-200`) now points at the theme's foreground colours, because its form select uses it. Keycloak's own dark mode stays off (`darkMode=false`), so PatternFly's dark styles never mix in.

Rejected:

- A consistent light page without JavaScript. The media query and the variant do the whole job cleanly, so there was no need to settle for it.
- A cookie for the theme choice, so the server could render the class (and the login page could read it). ADR 0043 rejected it: next-themes would fight it, and Keycloak's page is on another origin anyway.
- Rendering the menu buttons only after React mounts. With JavaScript, the header would jump when they appear.
- A form for the sidebar's toggle without JavaScript. A route and a cookie written by the server, for a navigation that can simply stay open.

## Consequences

- Without JavaScript a dark system gets the whole dark set and a light one the light set; no button in the header waits for a script.
- With JavaScript nothing changes: next-themes' class decides, before the first paint.
- The login page is dark on a dark system, whatever the viewer chose in the app. Someone who chose Light in the app on a dark system sees a dark login page.
- **The signed-in area's forms need JavaScript, and the area says so.** Creating a tenant, inviting, changing roles, billing and the email switch are client components that call the backend-for-frontend's JSON API (`@workspace/web-core`'s typed client). Without JavaScript a `<noscript>` notice above the page says that its forms need JavaScript; reading, moving between pages, changing the language and signing out work. Rejected: a plain-form route for each of these actions. That would be a second write path beside the JSON API for every action, each with its own CSRF and validation handling, for browsers without JavaScript in a signed-in app.
- The `scripting` media feature is Baseline, available across browsers since December 2023 (MDN). An older browser without JavaScript shows the buttons as before ADR 0046, and they do nothing.
- Verified by:
  - `packages/design-tokens/test/tokens.test.ts`: the dark set on `:root:not(.light)` under the media query, every colour, and `color-scheme` with each set;
  - `packages/design-tokens/test/keycloak.test.ts`: the login sheet's dark block has every dark colour and follows a change to it; the committed sheet is the generated one;
  - `packages/ui/test-browser/theme.spec.tsx`: every component with both themes, and axe, also for a page without a class on a dark and a light system, and for `light` on a dark system;
  - `packages/ui/test/stylesheets.test.ts`: the variant names `:root` in a selector only, never a block of variables;
  - `apps/web/test/app-shell.test.tsx`: the toggle and the sidebar carry their `noscript:` classes;
  - `apps/web/e2e/theme.spec.ts`: without JavaScript, on a dark and a light device, the body, header, buttons and an outline button's `dark:` border follow the device, `color-scheme` matches, and the theme button is hidden; with JavaScript, a chosen Light on a dark device turns the `dark:` styles off too;
  - `packages/ui/test/semantics.test.tsx`: the sidebar's markup (since docs/adr/0051 it is not hidden when collapsed);
  - `packages/web-core/test/error-fallback.test.ts`: the retry button is hidden without scripts, and a `<noscript>` link leads back to the same page;
  - `apps/web/e2e/layout.spec.ts`: without JavaScript the app area hides the theme, language and sidebar buttons and the tenant select, shows the sidebar although its cookie says collapsed, keeps the `<noscript>` language form, says that its forms need JavaScript, and moves to another tenant by its link; on a phone and a dark device the sidebar stays shown and the frame takes the dark colours;
  - `apps/web/e2e/login-theme.spec.ts`: the login page on a light and on a dark device has that set's colours on the page, the card, the button, the fields and the language select, and its logo, and passes axe's contrast check with a filled field.
- axe cannot run in a page without JavaScript, so the e2e tests check the colours there, and `pnpm ui:test` runs axe on the components in the same case (no class, light or dark system). The app's own markup has no `dark:` classes besides the theme button's icons, which are hidden there.
