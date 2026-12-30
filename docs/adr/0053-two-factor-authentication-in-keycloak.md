# 0053. Two-factor authentication stays in Keycloak; the app shows it and turns it off

- Status: Accepted
- Date: 2026-12-30
- Amends: [0009](0009-authentication.md) (a login can carry an action), [0026](0026-keycloak-login-theme.md) (the login theme has templates and a script of its own), [0034](0034-service-identities-with-client-credentials.md) (`notification-service` may also read events), [0048](0048-email-provider-port-and-resend.md) (the three security emails have a sender), [0050](0050-settings-area-and-the-account-in-keycloak.md) (a second card on the security page)

## Context

Users could sign in with a password only. The task asks for an authenticator app (TOTP) as a second factor, with recovery codes: setup, a status, turning it off, a warning email for each change, a recent sign-in before sensitive actions, and a limit on failed codes. Neither the secrets nor the codes may be stored in our databases.

Keycloak has all the parts: TOTP, recovery codes, pages for both, a brute-force limit and a record of account events. The question is where our part ends.

## Decision

**What happens where**

| Item                                              | Where                  | How                                                                                                                    |
| ------------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Status, number of codes left                      | the app                | the security page reads the user's credentials from Keycloak's Account API, with their own token                       |
| QR code, setup key with copy button, verification | Keycloak's page        | the action `CONFIGURE_TOTP`, with a template of our login theme: all on one page                                       |
| Recovery codes: create, view, copy, download      | Keycloak's page        | right after the setup, and with the action `CONFIGURE_RECOVERY_AUTHN_CODES`; shown once, as Keycloak keeps only hashes |
| New recovery codes                                | the app, then its page | a question in the app, then the same page; the old codes stop working when the user finishes                           |
| Turning it off                                    | the app                | a confirmation, then the server deletes the credentials through the Account API: the codes first, then the app         |
| Second step at sign-in, with app or recovery code | Keycloak's page        | its browser flow; the recovery code step is an alternative to the app's code                                           |
| Results                                           | the app                | a toast after every action, also one that was cancelled                                                                |

- **The secrets never pass through our servers.** Showing the QR code in the app would mean making or carrying the secret there. So the app sends the browser to Keycloak (`GET /auth/two-factor?action=…`), which is an ordinary login with a purpose: state, PKCE and a new session. The page looks like the app through the theme.
- **The way back names a result, and proves nothing.** It only chooses a message. The page reads the real state, and never says "on" when it is off.
- **A recent sign-in.** Keycloak asks for it before its own pages when the last one is older than 5 minutes. For turning it off, our server checks the same from `auth_time` in the access token, and answers 403 with the code `sign-in-again`. The app then sends the user through a sign-in with password and second factor, and comes back with the question open.
- **Failed codes**, from the app or for recovery, count like failed passwords. The realm's limit goes from 30 to 10, after which the account waits.

**The emails come from Keycloak's record, not from the app**

- The notification service reads Keycloak's events (`UPDATE_CREDENTIAL`, `REMOVE_CREDENTIAL`) every 10 seconds (`ACCOUNT_CHANGES_INTERVAL_MS`) and queues the matching email. So a change is told even when the browser never comes back to the app, as with a thief who has a stolen session.
- Each event's ID is the ID of its email, so none is queued twice, and replicas need no lock. After a start the service reads back 7 days, as long as Keycloak keeps the events; then an hour each round. A notice that cannot be queued waits by itself and holds up no other.
- The codes that come with a setup, within 10 minutes and in the same session, are not told separately. All later ones are.
- `notification-service` gets the right `view-events`. Keycloak records only those two kinds of event, so no list of sign-ins with IP addresses arises.

**The realm.** `pnpm infra:up` applies all of this to an existing realm too. Two of the settings live in Keycloak's built-in flow and required actions, which a realm file can hold only as a whole. They are changed by script (`keycloak-two-factor.ts`) instead of copying Keycloak's defaults.

Rejected:

- TOTP in a service of ours: the secrets would be ours to protect, and the sign-in would have two places that decide.
- Emails sent by the web app after the way back: closing the browser would prevent the warning.
- A Keycloak extension that sends events to RabbitMQ: a Java build and a plugin to maintain for a few emails.
- Deleting with Keycloak's action `delete_credential`: it removes one credential per visit, on a page of its own.

## Consequences

- **Order of deployment:** the realm's settings first, then the notification service, then the web app. Changes made before Keycloak records events are never told.
- **An administrator's changes are not told.** Keycloak records them as admin events, which are off here (checked on 26.8.2: deleting a user's credentials in the console leaves no event). See [future work H](../future-work.md).
- "Two-factor authentication is off" goes out when an authenticator app is removed. The app removes everything at once and offers no second app. Removing only the recovery codes, which the app never does by itself, is not told.
- The codes can be seen only when they are made. Who loses them makes new ones.
- Other environments need the realm settings by hand, or by the same script: the recovery code step as `ALTERNATIVE`, `add-recovery-codes` of `CONFIGURE_TOTP`, `failureFactor`, the event settings, and `view-events` for `notification-service`. Without the right, no security email goes out, and the log says so once.
- If the notification service is away for more than 7 days, older changes are never told. Rows of `system_emails` must be kept at least as long, or an email would be sent twice.
- `DELETE /account/credentials/{id}` is marked as deprecated in Keycloak 26. An upgrade of Keycloak must check it; `e2e/two-factor.spec.ts` fails if it is gone.
- The recent sign-in is our server's rule, not Keycloak's: whoever holds a user's access token could delete the credentials at Keycloak directly, for the 5 minutes it lives. The browser never has it; the services do ([future work G](../future-work.md)).
- The limit of 10 also counts wrong passwords, so locking somebody else's account takes fewer attempts than before. The wait starts at a minute.
- The theme now replaces three of Keycloak's templates. An upgrade must compare them with the parent's.
- Nobody is forced to use a second factor. A tenant-wide rule would be a new decision.
- Verified by:
  - `services/notification`: `security-notices.test.ts`, `test-integration/postgres-system-emails.test.ts`;
  - `apps/web`: `account-data.test.ts`, `two-factor.test.ts`, `settings-pages.test.tsx`, `test-integration/bff.test.ts` (the confirming sign-in), `e2e/two-factor.spec.ts` (the whole path with emails; light, dark, German, 360 pixels, axe, keyboard);
  - `infra:test` (an existing realm gets the settings; the tenth wrong code locks the account);
  - `tooling/scripts`: `keycloak-two-factor.test.ts`, `keycloak-theme.test.ts`.
