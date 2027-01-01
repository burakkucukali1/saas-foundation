# 0059. Icon buttons with tooltips in the members table

- Status: Accepted
- Date: 2027-01-01
- Amends: [0052](0052-members-with-names-and-a-role-on-the-invitation.md) (the role is changed in a dialog), [0057](0057-one-owner-and-what-every-member-may-read.md) (the owner's row)

## Context

Each row of the members table had a select and two text buttons. On a page of members that is the same words again and again, and on a phone three lines per person.

## Decision

- **`IconButton`** (`apps/web/src/app/_shell/icon-button.tsx`) is the one way to show an action on a row or an item as an icon only (the controls of the header and the close buttons in `packages/ui` stay as they are): shadcn's `Button` and `Tooltip`. The accessible name is required and says what happens to whom ("Change role of Bob Example"); the tooltip is the short form ("Change role"), on hover and on keyboard focus. It does not open when a dialog closed with the pointer gives the focus back.
- A row has a pencil and a bin. The pencil opens a small dialog with the role, so the row has no select any more. The bin asks first, as before.
- **The owner's row has neither**, for anyone: the owner role is not given or taken away in the app (ADR 0057). The server still refuses to remove the last owner.

Workspaces from before ADR 0057 may have several owners. To take the role from one of them, use the access service's API (`DELETE …/assignments/{id}`); the app does not offer it. That person stays a member without the role, and cannot be made an owner again.

Rejected: the pencil as the submit button of the select in the row. Someone who presses a pencil expects to edit, not to save.

## Consequences

- On a touch screen there is no tooltip. The icons are the common ones, and what they open says in words what it does.
- Tests: `members-panel.test.tsx` (icons, names, the owner's row), `e2e/members.spec.ts` (tooltips for pointer and keyboard, both dialogs, axe in light and dark, a narrow phone).
