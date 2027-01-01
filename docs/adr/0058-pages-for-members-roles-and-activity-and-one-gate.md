# 0058. Pages for members, roles and activity, and one gate for what the user may do

- Status: Accepted
- Date: 2027-01-01
- Amends: [0023](0023-role-editing-and-the-permission-choice.md), [0024](0024-tenant-members-through-tenancy.md), [0020](0020-audit-records.md) (the panels leave the tenant page), [0025](0025-app-layout-and-viewer-preferences.md) (no anchors any more), [0035](0035-invite-members-by-email.md) (a button sends an invitation again), [0050](0050-settings-area-and-the-account-in-keycloak.md) (three more sections, of a tenant only), [0051](0051-app-frame-with-the-shadcn-sidebar.md) (where the sidebar's Members and Roles lead), [0052](0052-members-with-names-and-a-role-on-the-invitation.md) (the two cards are on the members page)
- Amended by: [0061](0061-an-activity-page-that-says-who-did-what.md) (the activity page says who did what, in sentences), [0062](0062-members-roles-and-activity-in-the-sidebar.md) (the three pages are beside the settings, not in them, and the gate is their layout's; the sidebar's link to Activity asks from the browser), [0064](0064-the-viewer-in-the-sidebar-and-in-other-tabs.md) (that link's permission comes with the page)

## Context

Members, roles and activity were panels on the tenant's overview, one below the other, and the sidebar linked to anchors on it. Every member saw every control and learned from a refusal what they may not do. Since ADR 0057 the access service answers what the user may do.

## Decision

**Three pages in the settings of a tenant**: `/t/{slug}/settings/members`, `/roles` and `/activity`. The overview keeps the plan and the notifications.

- The account's settings (`/account`) do not have them: `settingsSections(scope)` in `lib/settings.ts` is the one list for both.
- The sidebar keeps Members and Roles, which lead to these pages, and marks them there instead of Settings. Activity is reached through the settings.
- Members and Roles are for every member. The link to Activity needs `audit.records.read`; whoever opens the address without it reads that their role does not allow it.

**One gate.** The settings layout reads `permissionsOf` once per request and gives the result to `PermissionsProvider` (`_shell/permissions.tsx`). Below it, `<Can all={[…]}>` shows its content only to who holds the named permissions, and `useMay()` answers the same question in code. The names have the type `Permission`, so a wrong one does not compile.

- What a user may not do is not rendered, rather than disabled: inviting, changing a role, removing, making, editing and deleting a role, sending an invitation again and withdrawing it.
- An invitation with a role gives that role, so the choice of a role in the invite dialog, and sending such an invitation again, also need `access.assignments.manage`. Without it one invites without a role.
- Without an answer from the access service nothing is offered, and the failure is reported.
- The gate is for the eye. Every service still checks each request (ADR 0057), so a page that is out of date offers a button that is refused, and does no harm. The next full load reads the permissions anew; a layout is not rendered again on a move between its pages.

**Roles are two components**: the list of roles, which is a reader's view without `access.roles.manage` (each role with what it allows), and the card for a new role, which is then not there.

Rejected:

- Asking for the permissions in the browser: one more request, and controls that appear late.
- A disabled control with an explanation: the task asks to hide, and there would be many of them.
- The gate around the whole app area: only the settings need it so far. Move the provider up when a page outside needs it.

## Consequences

- A new control that needs a permission goes inside `<Can>`.
- Addresses with `#members` and `#roles` lead to the overview only.
- Tests: `apps/web/test/team-pages.test.tsx` (each page in its layout, with and without the permissions), `members-panel.test.tsx` and `roles-panel.test.tsx` (each control by its permission), `settings.test.ts`, `navigation.test.ts`; in the browser `members.spec.ts` (a reader, a manager of members, sending again), `settings.spec.ts` (the page shown stands out, light and dark).
