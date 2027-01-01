# 0056. Every text a user reads exists in English, German and Turkish

- Status: Accepted
- Date: 2027-01-01
- Amends: [0016](0016-frontend-foundation.md) (the web app's languages), [0021](0021-notifications.md) and [0048](0048-email-provider-port-and-resend.md) (the emails' languages), [0026](0026-keycloak-login-theme.md) (the login page's languages), [0051](0051-app-frame-with-the-shadcn-sidebar.md) (Turkish has a flag too)
- Amended by: [0060](0060-role-names-and-permission-labels-in-every-language.md) (the contracts have `LOCALES` too, for the names of roles)

## Context

The app spoke English and German. The task adds Turkish and asks for a rule: from now on, every new text a user reads is written in all three languages, and a test fails when one is missing.

Most of that was in place: the web app's message files must have the same keys, the email templates' types require every language, and tests compare Keycloak's theme and the services' lists with the web app's.

## Decision

**The rule.** The app supports `en`, `de` and `tr`. Every text that reaches a user exists in all three in the same change: messages of the web app, emails, Keycloak's pages and emails, and the words for a refusal. It is also in [CLAUDE.md](../../CLAUDE.md). English stays the default and the fallback.

- **The web app's message files are the list of languages.** The services keep their own copy (`LOCALES` in notification, `INVITATION_LOCALES` in tenancy), because a domain layer imports nothing (ADR 0007). A test in each compares it with the files in `apps/web/messages`.
- **Services do not translate problems.** They answer with a status and a `code` (ADR 0049); the web app has the words. So an error text has one home.
- **A message also keeps its arguments.** The key tests of the web app and of Keycloak's texts compare them too: a translation that lost one reads well and says nothing. Every message of the web app is also formatted once per language, because an apostrophe before a brace, easily written in Turkish, turns the argument into plain text.
- **Turkish has suffixes that change with the word before them**, so a text does not attach one to a name from data: "Davet: North", not "North'a davet".
- **Dates, numbers, amounts of money and plurals** come from `Intl` through next-intl, never from a text. That includes the placeholder prices of the public page.
- **The database checks** of the emails' language are widened as `NOT VALID`, one migration per table, and validated in a last one. So a table is locked for a moment only, and never while another one is waited for. An email being sent holds its row: a migration that waits more than 5 seconds for it fails as a whole and is run again.

Rejected:

- One list of languages in `@workspace/contracts` for all: the domain layers could not import it, so the copies and their tests would stay.
- A `text` column without a check: a language nobody can write an email in would then wait in the queue until it fails.

## Consequences

- A product may change the list of languages; the rule then holds for its list.
- A new text costs three translations. The translations are ours; a product has them read by a native speaker before it is public.
- **Upgrade order:** migrate, replace every instance of the notification service, then tenancy, then the realm and the web app. An older notification service that meets `tr` gives the email up for good, a security notice included; one Turkish subscriber makes it fail the events of the whole workspace.
- **Going back** is the same in reverse. The wider checks can stay. Before an older notification service starts, `tr` must become `en` in `email_subscriptions`, in the pending `email_deliveries` and in the queued `system_emails`, in a migration in the form of [ADR 0011](0011-data-backfills-under-row-level-security.md): under forced row-level security a plain update changes nothing and says so nowhere.
- Verified by:
  - `apps/web/test/messages.test.ts` (keys, arguments, empty texts), `members-panel.test.tsx` (dates and plural in Turkish), `preferences.test.ts`;
  - `services/notification/test/domain.test.ts` and `system-emails.test.ts`, and its integration tests, which store every language;
  - `services/tenancy/test/invitations.test.ts` (the list), `tooling/scripts/test/keycloak-theme.test.ts` and `packages/email-layout/test/keycloak.test.ts` (Keycloak's texts);
  - `tooling/scripts/test-integration/infra.test.ts` (the login page and the password email of a running Keycloak);
  - `apps/web/e2e/language.spec.ts` (Turkish through the public page, the login and the app), `layout.spec.ts`, `settings.spec.ts`, `shell.spec.ts` and `two-factor.spec.ts` (axe and the phone width).
