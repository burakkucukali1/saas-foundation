# Future work

Do later, when the product needs it. Each item was deferred on purpose; the linked ADR or stage-log entry says why.

## A. Public self-registration in Keycloak

- **Today:** the realm has `registrationAllowed: false`, so a person without an account sees no "Register" link.
  Only users who can already sign in (created by an admin) can make a tenant through `POST /tenants`.
- **Needed when:** the product opens sign-up to the public.
- **Fix:** turn on `registrationAllowed` and `verifyEmail` (Keycloak already has a mail server and an email theme, ADR 0048; the theme needs the verification email's templates), apply the realm settings to an existing realm in `infra:up`, and add an e2e test that follows the verification email. Do it together with C, a per-email invitation limit (one address invited by many tenants), bot protection and a rate limit on registration, password reset, and a higher self-service concurrency bound (ADR 0039). The realm's user profile lets only administrators edit an email address (ADR 0050): let a new user set theirs once, and nobody change it later without a new verification. Medium; the Keycloak settings are unverified here.
- **See:** [ADR 0039](adr/0039-self-service-tenants.md), [Stage 34](stage-log.md#stage-34-self-service-onboarding-2026-12-28).

## B. Reserved slugs

- **Today:** a slug only has to match the format (3 to 63 lowercase letters, digits and inner hyphens).
  Names like `admin`, `api`, `support` or `security` can be taken as a tenant slug.
- **Needed when:** before the product is public: such a slug makes an official-looking URL, and would clash with real hosts if a copy moves to subdomains. (The tenant's name is free text; reserved slugs do not cover it.)
- **Fix:** a `RESERVED_SLUGS` list in tenancy's domain, refused by the provisioning rules (422 over HTTP, exit 2 in the CLI), so it applies to self-service and the operator CLI alike; a copied product extends the list. Also refuse `--` as the third and fourth characters (`xn--` lookalikes). Existing tenants keep their slugs. Amends ADR 0015. Small.
- **See:** [ADR 0015](adr/0015-tenant-provisioning-saga-and-silo-placement.md), [Stage 34](stage-log.md#stage-34-self-service-onboarding-2026-12-28).

## C. Failed sign-up attempts keep slugs

- **Today:** a failed provisioning saga is undone, but its tenant stays `failed` and keeps the slug.
  Self-service only counts a user's `running` or `compensating` saga, so after each failure the user can try a new slug and hold one more.
- **Needed when:** together with A, since public sign-up makes it reachable by anyone.
- **Fix:** refuse a new slug while the user has an unfinished failed tenant, with a 409 that names it and says to retry with the same slug and name, which still finishes it. A user stuck on it needs a way out: an operator retry, or an operator action that releases a failed tenant (or cap failed attempts instead of refusing). Narrow `unfinishedSlug` at the same time. Amends ADR 0039. Small.
- **See:** [ADR 0039](adr/0039-self-service-tenants.md), [Stage 34](stage-log.md#stage-34-self-service-onboarding-2026-12-28).

## D. Operators named individually in the audit trail

- **Today:** every operator uses `pnpm cli` through the one Keycloak client `operator-service` and its shared secret.
  The audit trail records each action, but its subject is always `operator-service`, never the person. Rotate the secret whenever the people who hold it change.
- **Needed when:** more than one operator exists.
- **Fix:** a token exchange from the operator's own sign-in (no shared secret), or one client per operator (keeps the service-client boundary). A spike and an ADR choose; the guards, the realm check and the clients' token-exchange setting match `operator-service` exactly today. The exchange brings back the leaked-session risk ADR 0038 rejected, so it would need: only an operator role may exchange, only to `operator-service`; MFA and a short session; a short-lived token that keeps the person's subject. Medium; token exchange in Keycloak is unverified here.
- **See:** [ADR 0038](adr/0038-operator-actions-as-a-service-client.md), [Stage 33](stage-log.md#stage-33-operator-actions-in-pnpm-cli-2026-12-28).

## E. An error page for the root layout

- **Today:** the root `error.tsx` and each frame's catch errors in the pages and the frames' layouts. An error in the root layout itself (`src/app/layout.tsx`: the locale, the nonce, the providers) falls to Next.js's built-in page: unstyled, in English, without the `<noscript>` link.
  Next.js handles it only with `global-error.tsx`, which replaces the root layout: it needs its own `<html>` and `<body>`, and has no message provider and no locale.
- **Needed when:** before the product is public. Review on 2027-03-31.
- **Fix:** `src/app/global-error.tsx` with the theme's stylesheet, `retry` and a link back. It shows the message in every locale of the message files, each marked with its `lang`, since it cannot know the visitor's. Add a unit test like `test/error-boundaries.test.tsx`. Small.
- **See:** [ADR 0047](adr/0047-open-menus-error-boundaries-and-current-image-packages.md), [Stage 43](stage-log.md#stage-43-test-gaps-and-image-packages-2026-12-29).

## F. Deleting a tenant or an account

- **Today:** neither exists. The danger zone of a tenant ends its subscription; the danger zone of an account is empty and says so.
  An operator can remove a user in Keycloak's console, which leaves their memberships and roles behind.
- **Needed when:** before the product is public: privacy law gives people a right to have their data deleted.
- **Fix:** a tenant: a saga like provisioning (ADR 0015) that every service with tenant data takes part in, with a waiting period, a last export and an audit record that outlives it. An account: refuse while the user is the last owner of a tenant, end the memberships, clear their ID from `system_emails` in the notification service, then delete the user in Keycloak, with a recent sign-in and an email before and after. Both behind the danger zone's confirmation, typing the name. Large; needs ADRs on retention and backups.
- **See:** [ADR 0050](adr/0050-settings-area-and-the-account-in-keycloak.md), [Stage 46](stage-log.md#stage-46-settings-area-2026-12-30).

## G. Narrower rights at Keycloak

- **Today:** the notification service's account has `manage-users`, for one call: the password email. Whoever holds its secret can change any user of the realm.
  A user's token that the web app sends to a service could also read and change that user's own Keycloak account while it lives (5 minutes).
- **Needed when:** before the product is public. Review on 2027-03-31.
- **Since Stage 49** "change" includes turning two-factor authentication off, without the recent sign-in the app asks for ([ADR 0053](adr/0053-two-factor-authentication-in-keycloak.md)).
- **Fix:** evaluate Keycloak's fine-grained admin permissions, to leave the service only the email and keep administrators out of its reach; if they cannot, put the call in a small service that does nothing else. Give the services a token without the `account` audience, and the Account API one of its own. Medium; needs an ADR.
- **See:** [ADR 0050](adr/0050-settings-area-and-the-account-in-keycloak.md), [Stage 46](stage-log.md#stage-46-settings-area-2026-12-30).

## H. Emails about an administrator's changes to a second factor

- **Problem:** when an administrator removes a user's authenticator app or recovery codes at Keycloak, the user gets no email. Someone with a stolen administrator's account, or with the secret of `notification-service`, could do it unnoticed. Removing only the recovery codes is not told either, whoever does it.
- **Today:** Keycloak records such changes as admin events, which are off. The security page shows the new state.
- **Fix:** record admin events without their content, read those about credentials in the notification service next to the account events, and add a kind of email for them. Medium; amends ADR 0053.
- **See:** [ADR 0053](adr/0053-two-factor-authentication-in-keycloak.md), [Stage 49](stage-log.md#stage-49-two-factor-authentication-2026-12-30).
