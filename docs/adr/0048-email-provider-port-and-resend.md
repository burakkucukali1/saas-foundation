# 0048. Send every email through one provider port, with Resend or SMTP behind it, in one layout

- Status: Accepted
- Date: 2026-12-30
- Amended by: docs/adr/0050 (the notification service asks Keycloak for the password email, within limits), docs/adr/0053 (the security emails are sent for the changes Keycloak records), docs/adr/0056 (Turkish), [0069](0069-unsubscribe-links-and-emails-that-end-with-the-permission.md) (unsubscribe headers), [0070](0070-send-changed-emails-under-a-new-key.md) (a conflict over changed content)
- Amends: [0021](0021-notifications.md) (HTML emails, permanent errors), [0026](0026-keycloak-login-theme.md) (an email theme beside the login theme), [0035](0035-invite-members-by-email.md) (the state of an invitation email is recorded, and it is tried up to three times), [0039](0039-self-service-tenants.md) (the welcome email is queued)

## Context

The notification service sent plain-text emails over SMTP only. Each kind had its own way: notifications were queued and retried, while invitations and welcome emails were tried once, with no record. A refused address was retried like a server that is down. Later stages need emails for password resets and two-factor changes.

The task asks for Resend, a central service behind a provider port, one shared layout in every language, and delivery states. SMTP to Mailpit stays for local work, and Resend is used only when its key is set.

Two emails carry a secret link:

- **The invitation.** Its token exists only in the email (ADR 0035), so it must not be stored in a queue.
- **The password reset.** Keycloak makes the link and hands it to nobody: its API only sends it by email.

## Decision

- **The port** is `EmailSender` in the service's application layer: `send({ to, content, idempotencyKey })`, with two optional fields since 0069 and 0070. `content` is structured text, so an adapter only chooses the transport. A failure is an `EmailSendError` with a code, `retryable`, and the provider's wait if it names one. It never carries the provider's message, which can quote an address.
- **Two adapters**, `resendEmailSender` and `smtpEmailSender`. As with billing (ADR 0037), another provider is a new adapter and one case in `createEmailSender`.
- **One choice.** `emailProvider(config)` picks Resend when `RESEND_API_KEY` is set, and SMTP otherwise. Locally `localEmailProvider` in `tooling/scripts` decides from `.env` for the notification service and Keycloak together. `pnpm web:e2e` always uses Mailpit.
- **Resend over its HTTP API with `fetch`.** The service needs one request, so no SDK is added. Each email has an idempotency key, hashed because it is made from ids. Resend keeps it for 24 hours, so a retry after a lost answer does not send twice.
- **Retryable or permanent.** Permanent: the provider refused this email (Resend 400 and 422, and 409 unless the conflict passes by itself or 0070 applies; SMTP 5xx). Retryable: rate limits, outages, timeouts, and errors of our own configuration (a wrong key or domain, a refused login, no TLS), which are not the email's fault. The five attempts take about eight minutes, so a longer outage or misconfiguration still ends in `failed`.
- **States.** `queued` (`pending` for notifications), `sent` and `failed`, with the reason `permanent` or `exhausted`. A failed row is the dead letter: it is kept with its error kind, and never retried by itself. Waits start at 30 seconds and double, up to one hour, or longer if the provider asks, within that hour. After five attempts it is given up.
- **System emails** (`welcome`, `two-factor-enabled`, `two-factor-disabled`, `recovery-codes-regenerated`) are queued in the new table `system_emails`. The address and the facts are deleted once the email is sent.
- **The invitation** is still sent while the caller waits. It is tried up to three times, and no try starts later than ten seconds after the first. One try takes at most 20 seconds, so the tenancy service (35 seconds) and the web app (45 and 60 seconds) outwait it. `system_emails` records its state only: no address, no link. When they fail, the invitation is withdrawn and the inviter is told (ADR 0035).
- **The password reset** is sent by Keycloak itself. Its SMTP server is the same provider: Mailpit locally, or Resend's SMTP server with the same key. `infra:up`, `web:dev`, `web:start` and `web:e2e` apply it to the running realm.
- **One layout**, `packages/email-layout`: HTML and plain text from the same content, inline styles from the theme file, dark colours where the mail client supports them, no images. The service uses it directly. `pnpm keycloak:theme` generates Keycloak's email templates from it, and a test fails while they are out of date.

Rejected:

- **Queuing the invitation with its link encrypted.** The secret would be stored, and a key would have to be managed.
- **A Keycloak extension that posts emails to our service.** It is Java code to build and upgrade with every Keycloak release, and it would bring the reset link into our stack.
- **Our own password-reset tokens.** Identity stays in Keycloak.
- **Resend's templates.** The texts would live outside the repository and work with one provider only.

## Consequences

- A provider switch touches one adapter and the configuration, not the emails.
- Keycloak's emails have no row in our tables, except the password emails users ask for in the app (ADR 0050). Their failures are in Keycloak's log and events, and in the answer to the request that asked for them.
- Keycloak's `executeActions` email speaks of a password reset, the only action the foundation asks for by email. Another action needs its own text.
- With Resend, a third party handles the invitation and password-reset links, and may keep sent emails where people with access to its dashboard can read them. So: use a key with sending access only, limit who can open the dashboard, and keep click tracking off for the domain, because it sends every link through a tracking host. What Resend keeps was not checked in its documentation.
- With Resend set in `.env`, local runs keep the product's own limit of invitations a day, because the emails are real.
- Keycloak stores its SMTP password in its database, as it does for any SMTP server.
- Rows are kept without limit, like the notifications and deliveries of ADR 0021: retention is deferred with theirs. A failed row keeps its address until then. A `queued` row without an address that is older than a minute is an invitation or a password reset (ADR 0050) whose outcome is unknown, because the process stopped during the send or the identity provider did not answer in time; the dispatcher leaves it alone.
- The migration must run before the new version starts. If it has not, sending fails before the provider is asked, so no email is sent twice.
- A given-up email is sent again only by a person changing its row. There is no tool for it.
- SMTP has no idempotency key: a connection lost after the server took the email can send it twice, as before.
- The adapter follows Resend's documentation, read on 2026-12-29, and is tested against a local HTTP server. Checked against the real Resend on 2026-12-31, by HTTP and by SMTP (Keycloak), with its test addresses only: `pnpm resend:check` (every system email and the invitation, in both languages), and once in the browser the welcome email, an invitation and a password reset, whose links were followed. An email to `bounced@resend.dev` is `sent` here and `bounced` at Resend, as decided above. A sender whose domain is not verified is a 403 `validation_error` and is retried.
- Verified by `services/notification/test/email-senders.test.ts` and `system-emails.test.ts`, `services/notification/test-integration/`, `packages/email-layout/test/`, `tooling/scripts/test/email-provider.test.ts`, and `pnpm infra:test`, which reads a German reset email sent by Keycloak in Mailpit.
