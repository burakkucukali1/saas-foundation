# 0069. Unsubscribe links, and notification emails that end with the permission

- Status: Accepted
- Date: 2027-01-02
- Amends: [0021](0021-notifications.md) (how an email subscription ends), [0034](0034-service-identities-with-client-credentials.md) (a fifth client and a service-only operation in access), [0048](0048-email-provider-port-and-resend.md) (a message may carry an unsubscribe address)

## Context

Two gaps were left open in 0021:

- Only a signed-in member could stop the emails. Gmail and Yahoo want a one-click unsubscribe (RFC 8058) from large senders, and a reader who cannot find one reports the email as spam.
- The permission was checked when someone subscribed and never again. Whoever lost `notification.notifications.read` kept getting the workspace's emails.

## Decision

**Unsubscribing from the email**

- Every notification email has the headers `List-Unsubscribe` and `List-Unsubscribe-Post`, and a visible link below the footer. Invitations, welcome and security emails have neither.
- The link holds a token: tenant, subject and expiry, signed with HMAC-SHA256 and the new secret `UNSUBSCRIBE_SECRET`. Nothing is stored. It allows one thing, to end that subscription.
- It expires 90 days after the notification. The time counts from the notification, not from the sending, so that a repeated attempt sends the same email: Resend refuses another content under the same idempotency key.
- The header's address is `POST /api/unsubscribe?token=` of the web app. It is the only route that takes a POST from any origin: it reads no cookie and no body, and the token decides. It answers an empty 200.
- The visible link opens `/unsubscribe?token=`, in the reader's language and without a sign-in. A button ends the emails; opening the page does not, because mail scanners open links.
- The notification service checks the token in `POST /unsubscribes`, its only operation without an access token.

**Ending with the permission**

- The notification service consumes `access.assignments.changed.v1` (looks at that person) and `access.role.changed.v1` (looks at every subscriber of the tenant). Losing the membership already ended the subscription (0021).
- The events do not say what someone may do now, so the service asks: `POST /v1/tenants/{id}/permitted-subjects` in access, for one permission and up to 100 subjects. The answer is of now, so the order of the events does not matter. "No answer" never means "nobody": the event is tried again every 30 seconds for an hour.
- These two events have a consumer of their own, `notification.access-changes`. While access is down, the other events do not wait. It takes one event at a time: it asks inside the event's transaction, so a slow access service holds one database connection of each instance and no more.
- Who may no longer read loses the subscription and the emails not sent yet. It does not come back with the permission: they ask for the emails again.
- Only the client `notifier-service` may ask. It is a second client of the notification service, because the token of `notification-service` may change users in Keycloak (0050) and must not travel to other services.

## Alternatives considered

- **Tokens stored in the database:** could be used once, but need a table, a cleanup and a write per email. An old link that ends a newer subscription does little harm.
- **Check the permission at every sending:** always exact, but a request per email, and no emails while access is down.
- **The permission in the events:** the access service would have to work out everyone's rights at each change of a role, and consumers would depend on the order.
- **A local copy of roles in the notification service:** a second place that decides on access.

## Consequences

- New required settings of the notification service: `NOTIFIER_CLIENT_SECRET`, `UNSUBSCRIBE_SECRET` and `WEB_APP_ORIGIN`. Locally: `pnpm env:init`, then `pnpm infra:up`. Elsewhere: create the client `notifier-service` as in the realm file.
- Upgrade order: access, then the web app, then notification. Coming from 1.0.0 in one step, notification is replaced first (CHANGELOG). Until access is replaced too, its events wait and are tried again, for an hour at most; links in emails work once the web app is replaced.
- A new `UNSUBSCRIBE_SECRET` ends the links in all emails already sent. The switch in the settings still works.
- Whoever gets a forwarded email can end that subscription. Nothing else, and its owner can turn it on again. For its 90 days an old link also ends a subscription made later.
- After an hour without the access service the event is in `notification.access-changes.dlq`, with the usual alert. That person keeps the emails until someone replays it or another access event comes.
- `/api/unsubscribe` has no rate limit. A wrong token costs one call and never reaches the database; limit the address at the edge in production.
- A subscription made with a decision cached before the right was lost (up to 30 seconds, 0013), or stored at the same moment as the event is handled, stays until the next access event about that person or a role of the tenant. One made again while access is being asked is kept: only the subscription that was asked about is deleted.
- Subscriptions of people who lost the permission before this stage are not searched for. They end with the next such event.
- RFC 8058 wants the DKIM signature to cover both headers. That is the mail provider's part and is unverified here: check it with a real email once a sending domain exists. `https` is needed as well, which local runs do not have.
- Tests: `services/notification/test/unsubscribe.test.ts`, `notifications.test.ts`, the image test, `services/access/test/http.test.ts`, and end to end `notifications.spec.ts` and `members.spec.ts`.
