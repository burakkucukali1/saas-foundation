# 0060. Role names and permission labels in every language

- Status: Accepted
- Date: 2027-01-01
- Amends: [0013](0013-access-and-authorization.md) (a role has a key and a name per language), [0023](0023-role-editing-and-the-permission-choice.md) (the role form), [0041](0041-shadcn-components-from-the-theme-file.md) (two more style attributes in the policy), [0036](0036-role-changes-before-and-after.md) (the event carries the names), [0056](0056-every-text-in-english-german-and-turkish.md) (`LOCALES` is in `@workspace/contracts` too, for the names of roles), [0057](0057-one-owner-and-what-every-member-may-read.md) (a role cannot take the name of a system role in any language)

## Context

A role had one name, a slug such as `shift-leads`, for readers of every language. The role form listed permission codes such as `tenancy.members.manage`. The app speaks English, German and Turkish ([0056](0056-every-text-in-english-german-and-turkish.md)).

## Decision

**A role has a key and a name in every language.**

- The access service makes the key, from the name in the default language and the start of the role's id (`shift-lead-0c0c0c0c`). It never changes. Programs still refer to a role by its id; the key is for the audit trail and for logs.
- `names` is `{ en, de, tr }`, all required, 1 to 63 characters, without line breaks and invisible characters. The languages are `LOCALES` in `@workspace/contracts`; the app shows the name in the reader's language, else in the default language, else the key.
- Two roles of a tenant never have the same name in the same language, whatever the case. Nor may a role take a name of a system role in any language, so that nobody passes for the owner. Letters of another script that look alike are not noticed: a reader could be deceived, but the role gains no permission. Both answer 409 `name-taken`.
- The system roles have their names in code: Owner, Inhaber, Sahip.

**The migration adds and removes nothing that runs.** The column `name` stays and holds the key; the new column `names` holds the names. Every existing role keeps its name as its key and gets it as its name in every language. An instance of the version before can write next to the new one: a role it makes has no `names`, and is read as if its name were the one in every language. If it renames a role during the replacement, that changes the key only, and the new name does not show. The unique names do not cover a role without `names` until someone edits it; a later migration can fill the rest and require the column. The table is locked while the migration fills it, which is short for the few roles a tenant has.

**The API and the event grow.** Role answers have `key` and `names`; the old `name` is still there, with the default language's name, and is deprecated. A request may still send one `name`, in the old form, which becomes the name in every language; an edit that sends back the `name` it was given keeps all the names. In `access.role.changed.v2`, `name` is the key and `names` is new and optional. The audit service refuses unknown fields, so it is replaced before access. Going back is the other way round: the web app, access, then audit, and only once audit has taken every event with `names`. An older access service shows the keys as names.

A role now holds at most 190 permissions instead of 200: with the names, the largest change would otherwise not fit into one event. No catalog comes near it.

**Permissions have words in the web app**, not in the catalog: `permissions` in `apps/web/messages` has a label and a description for each code, and a name for each area (the service). They are texts for people, so they live where the other texts do. A test fails when a code of the catalog has none in a language. A code the app does not know, as during a replacement, is "Another permission", never the code: two of them look the same in the form until the app is replaced too, and the service still gives nobody more than the editor holds. `pnpm service:new` and `pnpm project:remove-sample` write and remove the words with the codes.

**The role form** has a tab per language. A tab is marked while its name is missing or not allowed. A submit with a problem sends nothing, opens the first marked tab and says there what is wrong. On every other tab, a button copies the default language's name. Radix's tabs write two style attributes into the page, `outline:none` and `animation-duration:0s`. The Content-Security-Policy allows exactly these by their hashes, as it does the checkbox's (ADR 0041); neither can hide or move anything.

Rejected:

- A table of names, one row per language. The names are always read and written together with their role, and a column needs no join and no second policy.
- Renaming the column `name` to `key`: the version before would fail while it is being replaced.
- Labels of permissions from the access service's API: each new text would need a deployment of a service, and the texts would live in two places.

## Consequences

- A new language needs a migration in access (the check, the filled names, an index) besides the messages: the list is in docs/using-the-foundation.md.
- A role made through the old API has the same name in every language until someone edits it.
- A role that was named `inhaber` or `sahip` before keeps that name until its next edit, which asks for another.
- Tests: `services/access/test/domain.test.ts` and `http.test.ts` (rules, both request forms), `test-integration/role-names.test.ts` (the migration) and `postgres-access-store.test.ts`, `apps/web/test/permissions-messages.test.ts`, `role-form.test.ts` and `roles-panel.test.tsx`, `apps/web/e2e/tenants.spec.ts`, `tooling/scripts/test/permission-messages.test.ts`.
