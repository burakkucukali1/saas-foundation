# 0025. Frame every page with a header and a collapsible sidebar, and keep the viewer's choices in cookies

- Status: Accepted
- Date: 2026-12-27
- Amended by: docs/adr/0040 (picking a language applies it; locally, 127.0.0.1 redirects to localhost), docs/adr/0041 (the frame is composed from shadcn/ui's components), docs/adr/0042 (this frame is the signed-in app area's; public pages have a header only), docs/adr/0046 (without JavaScript the sidebar's toggle is hidden and the sidebar is always shown; it collapses with a class), docs/adr/0050 (Settings in the sidebar, Back in the header while in the settings; language and theme also in the settings), docs/adr/0051 (the frame is shadcn/ui's Sidebar: icons when collapsed, a sheet on a phone; the header has the page's title and a user menu; signing out is in the sidebar and in that menu), [0058](0058-pages-for-members-roles-and-activity-and-one-gate.md) (no anchors any more)

## Context

Until this stage every page rendered on its own in one narrow column: no shared header, no
navigation, and signing out only on the account page. The task asked for:

- a sidebar on the left, collapsible, its state remembered per viewer, keyboard and screen-reader
  accessible;
- a header with login/logout and a language switcher;
- a simple home page with placeholder content;
- responsive down to phone width;
- only components of `packages/ui` and tokens of `packages/design-tokens`; new components in
  `packages/ui` in the shadcn style;
- navigation to existing pages (tenant, roles, members);
- login and logout through the existing BFF OIDC flow, no token in the browser.

ADR 0016 took the locale from `Accept-Language` only and deferred a switcher ("a cookie overriding
`Accept-Language`"). Questions: where the two choices live, how a page renders them without a
jump, and what "per viewer" means for a viewer who is not signed in.

## Decision

- **One frame for every page** (`app/layout.tsx`): a "Skip to content" link, the header (menu
  button, the app's name, the language switcher, signing in or out), the sidebar, and the page.
  Pages keep their own `<main>`.
- **New components in `packages/ui`:** `Header`, `Sidebar` (a named `nav` landmark, hidden when
  collapsed), `SidebarHeading`, `NavLink` (`aria-current` for the page shown) and `SkipLink`. They
  take every style from the tokens and are in the theme gallery (theme swap and axe).
- **Per viewer means per browser.** Both choices are cookies of this host (`__Host-<project>-locale`
  and `__Host-<project>-sidebar`), for a year, apart from the session: they hold no personal data,
  work before signing in and stay after signing out. Recommended over storing them with the user:
  there is no user profile service, and a viewer who is not signed in has no user.
- **The sidebar state** is written by the browser (`document.cookie`, Secure, SameSite=Lax) when
  the menu button is pressed, and read by the server for the next page, so a collapsed sidebar
  renders collapsed: no jump, no script needed to show it right. A collapsed sidebar is `hidden`:
  out of the tab order and the accessibility tree. The menu button has `aria-expanded` and
  `aria-controls`. Recommended over `localStorage`, which the server cannot read. (Since ADR 0046
  it collapses with the `hidden` class, to the same effect, and without JavaScript the toggle is
  hidden and the sidebar always shown.)
- **The language** is a plain form (`POST /preferences/locale`), so it works without JavaScript.
  The route accepts only our Origin (as logout) and only configured locales (422), sets an
  HttpOnly cookie and redirects (303) to the path it came from (the query and the fragment are not kept), checked by
  `safeReturnTo`. The
  locale is the cookie's if it names a configured one, else `Accept-Language`, else the default.
  Each language is named in itself in every locale ("Deutsch", "English").
- **Signing in and out stay the BFF's OIDC flow** (ADR 0009): the header links to
  `/auth/login` and posts a form to `/auth/logout`. The account page no longer has its own
  sign-out button.
- **Navigation** lists home, the account (signed in), and the tenant shown, or else the viewer's
  first: its page, and its roles and members panels as anchors (`#roles`, `#members`) on that
  page. Recommended over pages of their own for roles and members: they exist only as panels, and
  the task asks for links to existing pages. Both anchors always exist: a viewer who may not see
  the members gets a card that says so instead of the panel. `NavLink` is a plain anchor, so the
  sidebar's links load the page in full; a `next/link` variant is deferred until a product needs
  client-side navigation there. (Since docs/adr/0051 the links are `next/link`, and what changes
  the tenants or the name refreshes the frame.)
- **Phone width:** below the `md` breakpoint the sidebar sits above the content, full width, and
  the header wraps. One layout, no separate mobile navigation.
- **Home page:** a welcome heading, the viewer's tenants when signed in, and three placeholder
  cards marked "Placeholder", with no data.

## Consequences

- Every page has the same frame, and the language can be changed on every page. (Since docs/adr/0042, this frame is the signed-in app area's, in `(app)/layout.tsx`; what follows about the root layout applies to it.)
- The layout reads the session and the viewer's tenants on every full page load. The page and the
  layout share one answer per render (`myTenants` is wrapped in React's `cache`), so pages that
  asked already ask no more; other pages ask once (unverified: no test counts the requests). A
  soft navigation does not render the root
  layout again, so the sidebar's tenants can be as old as the last full load (App Router behaviour, unverified
  here). Without an answer
  the sidebar shows the app's links only (not covered by a test).
- A viewer who clears cookies gets the defaults back: an open sidebar, and the browser's language.
- The sidebar state cookie is written by script, so it is not HttpOnly. It holds only `open` or
  `collapsed`.
- ADR 0016's deferred locale switcher is done (amended).
- Verified by:
  - `pnpm ui:test`: the new components take their styles from both themes, and pass axe;
  - unit tests in `apps/web/test`: the locale choice (`preferences.test.ts`), the links and the page
    marked current (`navigation.test.ts`), and the frame's first render (`app-shell.test.tsx`:
    skip link, named navigation, menu button state, a collapsed sidebar rendered collapsed);
  - Playwright in `apps/web/e2e/layout.spec.ts`: axe on the home page, the skip link, collapsing and
    opening by mouse and keyboard, remembered after a reload, the language switched and back with
    the cookie's attributes, the route refusing other sites, unknown languages and foreign return
    addresses, the sidebar's links to tenant, roles and members, sign-out from the header, and no
    sideways scrolling at 360 px with the sidebar open or collapsed.
