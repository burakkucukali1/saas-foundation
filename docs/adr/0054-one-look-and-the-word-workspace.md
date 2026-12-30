# 0054. One look for every page, and the word "workspace"

- Status: Accepted
- Date: 2026-12-30
- Amends: [0041](0041-shadcn-components-from-the-theme-file.md) (parts of shadcn/ui's `Field`), [0051](0051-app-frame-with-the-shadcn-sidebar.md) (the pages inside the frame)

## Context

The pages came from many stages. The same parts were written again on each: the title, a form field with its hint and error, a role's badge. They had drifted apart: fields stood closer to their labels in one form than in another, a role was blue in one list and grey in the next. The sidebar said "workspace" where the pages said "tenant". Reference screenshots were announced with the task but did not reach the session, so the look follows the task's written list.

## Decision

**One part for each thing that repeats**

- `PageHeader` (`apps/web/src/app/_shell/page-header.tsx`): the title of every page of the app area, "Not found" included, and for most one line about it.
- `Field`, `FieldDescription`, `FieldError` (`@workspace/ui`): shadcn/ui's, only the parts the forms use. A select in a field is as wide as an input.
- `RoleBadge`: the foundation's own roles stand out, a workspace's are quiet, "no role" is an outline.
- Status badges: the main colour for active or enabled, the destructive colour for what needs attention (a payment overdue), quiet otherwise.
- `Empty` for a page or card that has nothing to show. A sentence is enough for an empty list inside a card with more in it, and for a card that is hidden from the viewer.

**An action that takes something away for good asks first**, now also deleting a role: its members lose it. Withdrawing an invitation does not ask, since one can invite again.

**Users read "workspace"** ("Arbeitsbereich" in German), in the app and in the emails. Code, APIs, events, the CLI and the handbook keep "tenant": it is the exact term there ([glossary](../glossary.md)), and renaming contracts would break consumers for nothing. A product that calls it something else changes `apps/web/messages/*.json` and the email texts.

Rejected:

- A lint rule against a page with its own `<h1>`: the browser test measures the result instead.
- All of shadcn/ui's `Field`: groups, legends and orientations that no form uses.

## Consequences

- A new page uses `PageHeader`, cards, `Field` and `Empty`; [Add a frontend page](../using-the-foundation.md#add-a-frontend-page) says so.
- Whoever reads a support request has to know that a "workspace" is a tenant.
- Verified by: `apps/web/e2e/pages.spec.ts` (the pages of the app area: one title each, the same titles, cards and fields, one height per button size; axe in light and dark on what no other spec opens), `packages/ui` gallery tests, the badge checks of the members, roles, billing and settings tests, and tests that no message and no email says "tenant".
