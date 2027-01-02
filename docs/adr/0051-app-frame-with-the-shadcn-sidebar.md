# 0051. The app's frame: shadcn/ui's sidebar, a user menu and flags

- Status: Accepted
- Date: 2026-12-30
- Amends: [0016](0016-frontend-foundation.md) (the browser asks one more route), [0025](0025-app-layout-and-viewer-preferences.md) and [0042](0042-public-pages-and-the-app-area.md) (the app area's frame), [0037](0037-billing-and-the-payment-provider-port.md) (billing has a page, and the provider returns to it), [0041](0041-shadcn-components-from-the-theme-file.md) (the frame is shadcn/ui's `Sidebar` now), [0044](0044-language-menu.md) (the menu shows flags), [0046](0046-the-system-colour-scheme-without-javascript.md) (what collapsed means; the user menu needs a script)
- Amended by: [0054](0054-one-look-and-the-word-workspace.md) (the pages inside the frame share their parts; the app says "workspace"), docs/adr/0056 (Turkish), [0058](0058-pages-for-members-roles-and-activity-and-one-gate.md) (where the sidebar leads for Members and Roles), [0062](0062-members-roles-and-activity-in-the-sidebar.md) (Members, Roles and Activity in the workspace group, and the permissions asked from the browser), [0064](0064-the-viewer-in-the-sidebar-and-in-other-tabs.md) (the permissions come with the page, and a tab loads again for another user)

## Context

The app area had a plain column of links that disappeared when collapsed, and a header with the product's name, the username and "Sign out". The task asks for a sidebar with the workspace, icons, groups and a collapsed view with tooltips; Projects, Billing and Settings as pages of the menu; an upgrade button that shows only when there is an upgrade; a compact header with the page's title, a language menu with flags, and a user menu. It names shadcn/ui as the component library.

ADR 0041 had kept shadcn/ui's `Sidebar` out: it sets its widths in `style` attributes, which our Content-Security-Policy refuses in the server's HTML, uses arbitrary values, and writes its own cookie.

## Decision

**The sidebar**

- **shadcn/ui's Sidebar, adapted** (`packages/ui/src/components/sidebar.tsx`), with its Sheet and Tooltip. The changes are listed at the top of the file. The main ones:
  - widths are classes from the theme's scale;
  - the app holds the open state and writes the cookie of ADR 0025, so the server renders the right state at once;
  - a phone has a button of its own, chosen by CSS and not by measuring the window;
  - no Ctrl+B, which editors use for bold.
- Our own `Sidebar`, `SidebarHeading` and `NavLink` are removed.
- **Collapsed means icons.** Links stay reachable and keep their names; a tooltip shows the name under the pointer or the focus. The look hangs on the variant `rail:`, which does not apply without JavaScript: nothing could open the sidebar again there (ADR 0046).
- **On a phone it is a sheet** over the page. It closes with Escape, its button, a link, or another workspace, and gives the focus back.
- **The menu** is data (`lib/navigation.ts`), in four groups: General, Workspace, Team, Manage. The same file says which page a path shows, for the marked item and the header's title.
- **Its links are `next/link`**, so the frame stays and only the page changes. ADR 0025 had them load the page in full. The frame's tenants, name and address are therefore as old as the last full load or `router.refresh()`: whatever changes them in the browser must call it, as creating a tenant, accepting an invitation and changing the name do.
- **On the page of a tenant that is not in the list**, the sidebar shows the app's own links and no tenant, never another one in its place.
- **Signing out stays a plain form** at the bottom, which needs no JavaScript.

**The pages**

- **Projects is an extension point.** The page has an empty state and nothing else: no data, no permission, no service. A product replaces it.
- **Billing has its own page**, `/t/{slug}/billing`, with the plan and the subscription. The payment provider sends the browser back there. The billing service accepts that path besides `/t/{slug}`, so an older web app keeps working. The other way round does not: an older billing service refuses the new path, so billing is deployed before the web app.
- **The upgrade button** asks `GET /api/tenants/{slug}/billing/upgrade` from the browser: yes if the tenant can buy a plan now and the viewer may see the subscription. The rule is the one the billing panel uses. The layout cannot ask on the server, since Next.js keeps it while the tenant changes. Until there is a yes, nothing shows.

**The header**

- **The user's name and address** come from Keycloak's Account API with the user's own token (ADR 0050), once per page load. The page waits two seconds at most, and shows the username without an answer.
- **Avatars are initials**, never pictures: no uploads and no third-party image service.
- **Flags stand beside the languages**, as the task asks. ADR 0044 had refused them because a flag is a country. That stays true, so the flags are decoration only: the name of the language is what screen readers get, and the menu shows it next to the flag. They are SVG files in `public/flags`, not emoji, which Windows does not draw.

| Locale | Flag           | Shown as |
| ------ | -------------- | -------- |
| `en`   | United Kingdom | EN       |
| `de`   | Germany        | DE       |
| `tr`   | Turkey         | TR       |

Rejected:

- Asking for the upgrade in the layout, or with the page: the first goes stale on a change of tenant, the second gives every page a call it does not need.
- Putting the name and address into the session at sign-in: a changed name would show only after the next sign-in, and the session would hold more personal data.

## Consequences

- A new page needs a line in `lib/navigation.ts` and its words in every message file.
- A new locale needs a flag in `LOCALE_FLAGS`; the types refuse one without.
- Every full page load makes one more call to Keycloak, and the browser asks for the upgrade at most every five minutes per tenant until the page is loaded in full again.
- After a purchase the browser can be back before the provider's webhook. Since Stage 72 the tab remembers in its session storage that it left for the checkout, and asks for the upgrade every three seconds for up to a minute after the return, until the offer is gone. In another tab, without session storage, or when the webhook takes longer than that minute, the button can stay for up to five minutes. Checkout refuses a second subscription.
- The page stops waiting for the name after two seconds, but the call to Keycloak runs on, up to its own limit of ten. Accepted: the profile page shares the answer.
- The new pages have no loading screen: the server sends them whole, as every page here (ADR 0050).
- The sidebar's content renders twice while the phone's sheet is open, so it may hold no fixed ids.
- Verified by:
  - `packages/ui`: the sidebar open, collapsed and as a sheet, in every theme and mode, with axe (`theme.spec.tsx`); its markup (`semantics.test.tsx`);
  - `apps/web/test`: `navigation.test.ts`, `shell.test.tsx`, `app-shell.test.tsx`, `initials.test.ts`;
  - `apps/web/e2e/shell.spec.ts` (keyboard, tooltips, sheet, user menu, axe in light and dark, phone, German), `layout.spec.ts` (without JavaScript), `language.spec.ts` (flags), `billing.spec.ts` (the upgrade appears and goes).
