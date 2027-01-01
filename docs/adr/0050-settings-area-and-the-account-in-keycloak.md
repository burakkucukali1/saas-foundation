# 0050. One settings area; Keycloak keeps the profile and sends the password email

- Status: Accepted
- Date: 2026-12-30
- Amends: [0009](0009-authentication.md) and [0016](0016-frontend-foundation.md) (a third server module for pages), [0021](0021-notifications.md) (the email switch moves), [0025](0025-app-layout-and-viewer-preferences.md) (Settings in the sidebar, Back in the header), [0034](0034-service-identities-with-client-credentials.md) (a third service client, `notification-service`), [0037](0037-billing-and-the-payment-provider-port.md) (cancelling moves), [0048](0048-email-provider-port-and-resend.md) (who asks for the password email)
- Amended by: docs/adr/0052 (a second client of Keycloak's Admin API, `directory-service`, which may only view users), docs/adr/0053 (two-factor authentication on the security page), [0058](0058-pages-for-members-roles-and-activity-and-one-gate.md) (three more sections, of a tenant only), [0062](0062-members-roles-and-activity-in-the-sidebar.md) (the sections of a tenant only are gone again; the settings are wider)

## Context

Settings were spread over the app: the account page showed the user ID, the tenant page held the email switch and the button that cancels the subscription, and language and theme were in the header only. Users could change neither their name nor their password.

The task asks for a settings page with a sidebar of its own (General, Profile, Security, Danger Zone), a name saved in Keycloak through the backend-for-frontend, a read-only email address, a button that sends the password email through the central email service, and every destructive action of a tenant or an account behind a confirmation.

What the current Keycloak (26.8.2) does was checked against a running container before deciding.

## Decision

**The area**

- **Two addresses, one set of pages.** `/t/{slug}/settings/{general,profile,security,danger-zone}` for a tenant, and `/account`, `/account/{general,security,danger-zone}` for a user without one. Profile and security are the same components. `/account` stays the profile, so old links work.
- `lib/settings.ts` holds the addresses. The settings' sidebar, the header's Back link and the main sidebar read them from there.
- **No `loading.tsx`.** It streams the page in with a script, and without JavaScript the page would never appear (ADR 0046). The link that was picked shows a spinner instead (`useLinkStatus`).

**The profile**

- The backend-for-frontend reads and writes it at **Keycloak's Account API with the user's own token**, in `src/server/account-data.ts`. A user can only reach their own account, and no service gets a right over users for it.
- Keycloak has a first and a last name; the app shows one full name, split at its last space.
- Keycloak replaces the whole account on a write, so the app reads it, changes the names and sends the rest back.
- **The email address is read-only**, and Keycloak enforces it: the realm's user profile lets only administrators edit it, and the username. It is the sign-in name's recovery address and the one invitations are checked against (ADR 0035).

**The password email**

- The web app asks the notification service (`POST /me/password-reset-emails`), which asks Keycloak (`execute-actions-email` with `UPDATE_PASSWORD`). Keycloak makes the link, keeps it to itself, and sends it through the same provider and layout (ADR 0048). The link works for one hour.
- The user comes from the verified token, never from the request. A service's token is refused.
- **Limits:** one email a minute and five in 24 hours per user, counted in `system_emails` under a lock of that user. The table keeps the user's ID, no address and no link; the ID stays on the row until retention of the table exists (deferred, ADR 0048). An email that certainly did not go out does not count; one without an answer in time does.
- Keycloak writes the email in the language of the account's `locale` attribute, so the web app saves that first. If that fails, the email still goes out, in the default language.
- `notification-service` is a confidential client with client credentials only. Its service account has `manage-users`, the smallest role Keycloak has for this call, and its token reaches only Keycloak's admin API, not our services.

**The danger zone**

- Ending the subscription at the end of its period moves there from the billing panel, behind shadcn/ui's AlertDialog. "Keep renewing" stays in the panel, as it destroys nothing.
- Deleting a role, removing a member and withdrawing an invitation stay in their lists: they concern one row.
- Deleting a tenant or an account does not exist, and is not invented here (`docs/future-work.md`, F).

**Dialogs and the Content-Security-Policy**

- An open modal stops the page behind it from scrolling with a style element. It carries the nonce that `get-nonce` holds, so the root layout hands it the request's nonce (`_shell/style-nonce.tsx`). The policy does not change.

**Existing realms:** `pnpm infra:up` creates the client, applies the user profile, and gives the realm file's users their account roles. Imported users lack the roles Keycloak gives to users made in a realm.

Rejected:

- **A user service with its own profile table.** Identity stays in Keycloak, and names would live twice.
- **Changing the profile through the Admin API.** It needs a right over every user for something a user may do themselves.
- **The web app calling the Admin API for the password email.** The app that faces the browser would hold `manage-users`; the limits and the record would be there too.
- **Keycloak's own "forgot password" page as the button's target.** It would sign the user out of the flow and ask for the address again.

## Consequences

- `manage-users` allows more than sending this email: whoever holds the notification service's secret can change any user of the realm. Keycloak has no narrower role for the call without its fine-grained admin permissions, which were not evaluated. Treat it like an administrator's password. Narrowing it is future work (`docs/future-work.md`, G).
- The notification service reaches Keycloak's admin API at the issuer's address. Where a proxy keeps `/admin` off the internet, as it should, let the service through on the internal network.
- The backend-for-frontend has no limit of its own on profile changes: they cost Keycloak a read and a write, and reach the user's own account only. An ingress limit belongs to the deployment.
- A role that may see the subscription but not change it is offered the button, and told in a toast that it may not: the web app does not know the viewer's permissions, the service decides.
- The notification service has a new required setting, `SERVICE_CLIENT_SECRET`; locally `pnpm env:init` adds `NOTIFICATION_CLIENT_SECRET`.
- User tokens carry the audience `account` as well, for the users of the realm file too. A service that receives one could read and change that user's account with it. This was already so for users made in Keycloak. A service passes a user's token on to the access service only (ADR 0013). A narrower token for the services is future work (`docs/future-work.md`, G).
- Two changes to one account at the same moment: the last one wins, as in Keycloak's own console.
- The name in the token changes at the next refresh; the profile page reads Keycloak itself.
- Self-registration (`docs/future-work.md`, A) must let a new user set their address once: the user profile decides that too.
- Verified by `services/notification/test/password-reset-emails.test.ts`, `services/notification/test-integration/postgres-system-emails.test.ts`, `apps/web/test/{settings,profile,account-data,settings-pages}.test.*`, `apps/web/e2e/settings.spec.ts` (the email's link sets a password that signs in), `billing.spec.ts` (the dialog under the production policy), and `pnpm infra:test` (an older realm gets the settings).
