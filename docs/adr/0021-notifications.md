# 0021. Notify a tenant's members from events, by email first

- Status: Accepted
- Date: 2026-12-19
- Amended by: docs/adr/0035 (a service operation for the tenancy service sends invitation emails at once, stored and queued nowhere), docs/adr/0038 (the e2e operator is `pnpm cli plan change`, as the operator's own client), docs/adr/0039 (a second service operation sends the welcome email of a self-service tenant), docs/adr/0048 (one provider port with Resend beside SMTP, one HTML layout, permanent errors, a table for system emails), docs/adr/0050 (the email switch is in the tenant's settings), docs/adr/0056 (Turkish), [0069](0069-unsubscribe-links-and-emails-that-end-with-the-permission.md) (unsubscribe links; the emails end with the permission)

## Context

Stage 14 adds notifications. The tenant's members should hear about what concerns the whole tenant. The facts already exist as events: the entitlement service publishes plan changes and reached limits (ADR 0019), and it already says that notifications consume them.

The owner asked for:

- a service built from the template and fed by events;
- templates, channels with email first, and delivery state.

Open questions take the recommended option, recorded here. The local stack already runs Mailpit (ADR 0005), which catches every email.

## Decision

### A notification service that consumes the events

- `services/notification`, made with `pnpm service:new`. It consumes:
  - `entitlement.plan.changed.v1` and `entitlement.limit.reached.v1`: each becomes one notification of the tenant (kinds `plan-changed` and `limit-reached`);
  - `tenancy.member.added.v1` and `tenancy.member.removed.v1`: who is a member, by the tenancy service's membership version. A removal ends the member's email subscription.
- One consumer, `notification.events` (since 0069 a second one for access's events), parses each event with its contract (`@workspace/contracts`). A payload outside the contract goes to the dead-letter queue.
- The service publishes no events, so it has no outbox relay.
- Notifications, subscriptions and deliveries are control-plane data: one database, and no placement consumer (as ADR 0019 and 0020).

### Kinds and templates are code

- `src/domain/notification.ts` defines the kinds and the facts each one keeps, only those the text needs (for example plan and previous plan).
- `src/domain/templates.ts` holds the email text of every kind in every language of the web app (en, de and, since ADR 0056, tr). Its type requires all of them, so a kind cannot ship without its texts.
- Emails are plain text only, so no value becomes markup. Line breaks never reach the subject, so no value can start a mail header. Invisible format characters (`\p{Cf}`: bidirectional controls and marks, zero-width spaces) are dropped, so a subject cannot be made to read as something else.
- The languages are the web app's. Two unit tests keep them equal: the service's `LOCALES` against `apps/web/messages`, and the web app's `EMAIL_LOCALES` against its locales. Adding a language also means adding it to the `locale` CHECKs of the migrations.
- Rejected: templates in the database or a template engine. Nobody edits them at run time yet, and code is reviewed and tested.

### Who gets an email: members who ask, at their verified address

- On the tenant page a member asks for the tenant's notifications by email (`PUT /tenants/{id}/email-subscription`, body `{ locale, tenantName }`).
- The address is the one in the caller's access token, and only when Keycloak marks it verified (`email_verified`). It never comes from the body.
  - `@workspace/auth` exposes it as `Principal.email`.
  - A caller without a verified address gets 422.
  - Checked by running: the realm's access tokens carry the claim, through the default `email` scope (packages/auth integration test).
- Asking needs `notification.notifications.read`, so only members who may see the notifications can get them by email. The same permission lets a member read the list (`GET /tenants/{id}/notifications`).
- The emails name the tenant by `tenantName`. The web BFF takes it from the tenancy service, not from the browser, and drops control and bidirectional characters (the tenancy service allows them, this service refuses control characters). The service cannot check the name. A caller who reaches the service directly can choose it, but it only appears in that caller's own emails, at their own verified address.
  - Rejected: a local read model of tenant names from tenancy events. `tenancy.tenant.provisioned.v1` carries no name, and no rename exists yet.
  - Rejected: asking the tenancy API at dispatch time. The dispatcher has no caller's token.
- A subscription ends:
  - when the member unsubscribes;
  - when `tenancy.member.removed.v1` arrives with a version higher than the subscription's.
- Membership is ordered by the tenancy service's versions, as ADR 0015 prescribes, never by clocks:
  - `memberships(tenant_id, subject, version, present)` keeps the latest change applied. An event of the same or a lower version changes nothing. A removal stays as a tombstone (`present = false`).
  - A subscription stores the membership version it was made under (`member_version`, 0 when no event of the subject has arrived yet). A removal deletes the subscriptions of lower versions, with their pending emails. A member who came back (a later `member.added`) and subscribed again keeps the new subscription, whatever arrives late.
  - A subscribe is refused (403) while the latest recorded change is a removal. The access service follows the same event later, and its decisions are cached for up to 30 s (ADR 0013), so this closes the window in which a member who just left could subscribe again.
  - Subscribe and removal serialize on the membership row: the subscribe creates it at version 0 when missing, and locks it `FOR SHARE`; the removal's upsert waits for it, then deletes the new subscription too. Integration tests pause each transaction at the critical point and fail without the lock.
  - Rejected: comparing the event's time with the subscription's time (this stage's first version). It mixes two services' clocks. With the notification host ahead, a subscription made just before the removal survived it: an ex-member kept getting emails and could no longer unsubscribe.
- Pending emails of an ended subscription are dropped; sent and failed ones stay.
- An event that is queueing emails holds the subscriptions it read (`FOR KEY SHARE`). An unsubscribe or a removal waits for it, then also deletes the emails it queued. Those deletes wait at most 5 s (`lock_timeout`) and then fail, to be retried by the caller or the consumer.
- They never wait for the dispatcher. The email it is sending at that moment is skipped (`FOR UPDATE SKIP LOCKED`), and that send finishes. If the email is due again (a retry), the dispatcher finds no subscription and drops it unsent. Otherwise a slow mail server could make a removal time out until its event was dead-lettered, and the ex-member would keep the subscription. An integration test holds a send open during a removal.
- An index on the pending emails per subject (`1767000000001_pending-by-subject.sql`) serves these deletes; sent emails are kept, so the tenant's deliveries grow.
- Rejected: emailing every member through Keycloak's admin API. It needs a service account (a new secret), it reads personal data of people who never asked, and the access service decides per caller's token, so it cannot filter a list of members by permission.

### Delivery state and retries

- When a notification is stored, one email per current subscription is queued in the same transaction (`email_deliveries`, status `pending`).
- A dispatcher in the service sends due emails in rounds (every 2 s by default, at most 20 a round).
  - It finds due emails of all tenants in a transaction that sets `app.email_dispatcher` and no tenant. That setting may only read deliveries, as `app.outbox_relay` may only read and delete the outbox (ADR 0012). Inside a tenant transaction it gives nothing.
  - It sends each email in that email's tenant transaction, holding the row lock (`FOR UPDATE SKIP LOCKED`), so two replicas never send the same email at once.
  - It then stores the outcome:
    - `sent`, with the time;
    - or `pending` again, after 30 s, doubling each time;
    - or `failed`, after 5 attempts, kept for inspection and not tried again.
  - An email that cannot be written (a stored notification this code cannot read, or a template that throws) is `failed` at once (`unreadable`, `render failed`), so it never comes back every round.
  - A delivery whose attempt fails in the database is counted as an error of the round and tried in a later one. The other emails of the round are still sent.
  - The stored error is the error's kind and code only: messages can hold addresses.
- Delivery is at least once. If the mail server accepted an email but the outcome could not be stored, the email is sent again.
- The channel is a port (`EmailSender`), with two implementations: SMTP through nodemailer 10.6.7, and in memory for tests. SMS or push are the likely next channels.
- Locally the SMTP server is Mailpit, without a login (`SMTP_URL`). A relay that needs a login takes it in the URL, which is then a secret from the generated `.env` or the deployment's secret store.
- TLS is required. An `smtp://` connection must switch to TLS (STARTTLS, nodemailer's `requireTLS`) before it logs in or sends, so a stripped STARTTLS offer cannot downgrade it.
  - `SMTP_REQUIRE_TLS=false` is for a local server without TLS only. The local scripts and the image test set it for Mailpit, and an integration test shows Mailpit is refused without it.
  - A login in the URL is refused at start without TLS. So is a query or fragment in the URL, where nodemailer reads options such as turning certificate checks off.
- `EMAIL_FROM` is required: no default sender from a domain the product does not own.
- The email channel does not count toward readiness: without a mail server the service still records notifications, and the emails wait.

### Web app

- The tenant page shows a Notifications panel when the user may see it (a 403 hides it). It lists the ten latest notifications and has a switch to start or stop the emails, through the BFF route `/api/tenants/{slug}/email-subscription`.
- The browser sends only the language. The BFF adds the tenancy service's name of the tenant.
- `@workspace/web-core`'s client gains PUT, with its first caller.

### End-to-end test

- `web:e2e` starts the notification service with its emails going to the local Mailpit.
- The test:
  - bob asks for West's emails;
  - an operator changes West's plan through `tooling/scripts/src/web/e2e-operator.ts`. It runs the entitlement CLI with the entitlement app role, which it reads from `.env` itself, and gives that CLI no other variable. The test passes it only the tenant id, which `web:e2e` learns while provisioning (not a secret), and holds no database password. (Amended by ADR 0038: the e2e operator is now `pnpm cli plan change`, as the operator's own client, and `e2e-operator.ts` is gone);
  - the test then waits for a new email in Mailpit (by message id) and the notification on the page, and stops the emails again, also when a step failed.
- A second test sends the BFF route what a browser must not: another Origin, a form, an address in the body, an unknown language, a tenant that does not exist or is not bob's, and no session.
- West belongs to bob and no other test reads its plan.

## Consequences

- Notifications have no read state and are never removed. A retention job, like the one for the inbox, is deferred. It will also cover `memberships`: version-0 rows of subscribers and removal tombstones are kept until then, like access's `membership_versions`.
- Only tenant-wide notifications exist. Notifications to one person (an invitation, a role given) wait for events that carry what they need. **Invitations since Stage 30** (docs/adr/0035): not from an event, which would carry the link's secret, but from tenancy's call to `POST /tenants/{id}/invitation-emails`, sent while it waits.
- Permission is checked when a member subscribes, not when an email is sent: the dispatcher has no caller's token. A member whose role loses the permission keeps getting emails until they unsubscribe or leave the tenant. (Since 0069 the subscription ends with the permission.)
- The address is the one at subscribe time. A changed address in Keycloak applies once the member subscribes again.
- A subscription made before the subject's `member.added` arrived has version 0, so any removal ends it. That is safe: the access service let the request through, so the subject was a member.
- An email of a dead-lettered event is never sent; the event waits in `notification.events.dlq` for inspection.
- Failed deliveries are kept, but nothing shows them yet: an operator view, and an alert on failed deliveries, are deferred.
- No unsubscribe link in the email: unsubscribing needs a signed-in member. (Since 0069 every notification email has one.)
- The dispatcher's cross-tenant read sees addresses of all tenants, like the relay sees all outbox payloads. Only the service's own code sets the setting. A view or function that returns only the keys is deferred.
- The send runs inside the delivery's tenant transaction, which holds a pool connection and the row lock for up to the SMTP timeouts (10 s each). That is fine for one dispatcher with rounds of 20. With more replicas or larger rounds, a claim with a lease (`status = 'sending'`, `lease_until`) replaces the held lock.
- A crash after the mail server accepted an email but before the outcome was stored sends it again, and that attempt is not counted. Delivery is at least once.
- An email being sent while its subscriber unsubscribes and subscribes again is retried if that send failed, at the address it was queued for: one email of the earlier subscription, to an address the same user verified. Tying a delivery to its subscription's generation is deferred.
- A delivery whose attempt fails in the database itself (not the send) stays due and takes a place in the next round again. Many such rows at once would fill the rounds; the round's `errors` count is logged as a warning.
- An event locks every subscription of its tenant (`FOR KEY SHARE`) while it queues the emails. For very large tenants that is row-lock work on every event; queueing in batches would replace it.
- `email_deliveries_address_shape` was added to a table without production rows. A product that adds such a check to a populated table uses `NOT VALID` and then `VALIDATE CONSTRAINT`.
- Rounds take the oldest due emails of all tenants. One tenant with very many emails can delay the others' by rounds; per-tenant fairness is deferred.
- `email_deliveries` has tighter autovacuum settings, because each row changes several times. Sent and failed deliveries are kept; their retention comes with the notifications'.
- Subscribing and unsubscribing are not audited. The audit service records the platform's own events, and these change no one else's access. A product that treats them as consent records adds an event.
- A tenant rename will need a `tenancy.tenant.renamed.v1` event and a read model of names. The stored `tenant_name` columns are then replaced.
- Local mail never leaves the machine (Mailpit). A product sets `SMTP_URL` and `EMAIL_FROM` for its provider. SPF, DKIM and bounce handling come with that provider.
