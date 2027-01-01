# 0062. Members, roles and activity are pages of the workspace, not settings

- Status: Accepted
- Date: 2027-01-01
- Amends: [0020](0020-audit-records.md) (where the activity page is), [0058](0058-pages-for-members-roles-and-activity-and-one-gate.md) (where the three pages live, and where the gate stands; the sidebar's link, unlike the pages' controls, asks for the permissions from the browser), [0050](0050-settings-area-and-the-account-in-keycloak.md) (the sections are the same four for a workspace and the account; the settings are wider), [0051](0051-app-frame-with-the-shadcn-sidebar.md) (the sidebar's groups, and one more question from the browser)
- Amended by: [0064](0064-the-viewer-in-the-sidebar-and-in-other-tabs.md) (the permissions come with the page; the browser asks only after a move to another workspace)

## Context

Members, roles and activity were sections of a workspace's settings ([0058](0058-pages-for-members-roles-and-activity-and-one-gate.md)), and the sidebar linked to two of them. So the same page was in two navigations, and the settings mixed what belongs to the account with what belongs to the workspace. The owner asked for the three in the sidebar's workspace group and nothing but General, Profile, Security and Danger zone in the settings, with more room.

## Decision

**The addresses follow the navigation**: `/t/{slug}/members`, `/t/{slug}/roles` and `/t/{slug}/activity`, beside `/projects` and `/billing`. The pages are in the route group `t/[tenantSlug]/(team)/`, whose layout has the gate of ADR 0058 (`PermissionsProvider`).

- The settings have General, Profile, Security and Danger zone, for a workspace and for the account alike (`SETTINGS_SECTIONS`). Nothing in them asks for the permissions any more.
- The addresses below `/settings` are gone, without a redirect: they were never in a release, and no email or service links to them.

**The sidebar's workspace group** is Overview, Projects, Members, Roles and Activity; the group "Team" is gone. Who may see what is as before: Members and Roles are for every member, and the link to Activity needs `audit.records.read`. An item of `navigationOf()` names its permission in `needs`, and the sidebar shows it inside `<Can>`.

- The sidebar learns the permissions from the browser: `GET /api/tenants/{slug}/permissions` gives the signed-in user their own, as a member only. The app's layout cannot ask on the server, since Next.js keeps it while the workspace changes, as for the upgrade (ADR 0051). (Since docs/adr/0064 it asks for the workspace the page was loaded with, and the browser for any other.)
- Until there is an answer, and without one, the link is not shown. The answer is kept for five minutes or until the next full load. It decides nothing: the audit service checks every request.
- The pages' own controls still get the permissions from the server, so none of them appears late.

**The settings have more room.** Their navigation stands 16 pixels from the sidebar, and navigation and page together may be `max-w-xl` wide, a new step of the theme's `container` (64rem). All other pages stay centred at `max-w-lg`. The app's frame recognises the settings by `data-slot="settings"`, so no page has to pass a width to it.

Rejected:

- Only moving the links, with the pages still below `/settings`: the address would contradict the navigation, and the page would stand beside a settings navigation that does not have it.
- Asking for the permissions of every workspace in the app's layout: one request per workspace on every load.
- Showing Activity to everyone, as its page explains who may not see it: the links hide what a person may not use (ADR 0058).

## Consequences

- Without JavaScript the sidebar has no link to Activity; its address works (since docs/adr/0064: it has the link).
- For who may read the activity, the link appears a moment after the first load (since docs/adr/0064: at once).
- A product's own sidebar link that needs a permission sets `needs`.
- A theme file needs `container.xl`.
- Tests: `apps/web/test/navigation.test.ts` and `settings.test.ts` (the lists and addresses), `shell.test.tsx` (the link by its permission, the route), `team-pages.test.tsx` (each page in its layout); in the browser `shell.spec.ts` (the link of the page shown, in the sidebar and the phone's sheet, light and dark), `settings.spec.ts` (distances and widths), `members.spec.ts` (a member without the permission).
