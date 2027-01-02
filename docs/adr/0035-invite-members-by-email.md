# 0035. Invite members by email with a single-use link, instead of adding them by user ID

- Status: Accepted
- Date: 2026-12-28
- Amended by: docs/adr/0039 (self-service tenants start on a one-member plan; a tenant makes at most 20 invitations a day, withdrawn ones included; the per-address limit stays deferred), docs/adr/0045 (the page's referrer policy is `same-origin`), docs/adr/0048 (the state of the invitation's email is recorded, without its address or link, and it is tried up to three times), docs/adr/0052 (an invitation may name a role, and the member then joins with it), docs/adr/0057 (one owner, whom nobody can appoint; every member reads members and roles without a role; invitations need `tenancy.members.manage`; the event `tenancy.member.confirmed.v1`), [0058](0058-pages-for-members-roles-and-activity-and-one-gate.md) (a button sends an invitation again), [0066](0066-who-acted-in-plan-and-billing-events.md) (`tenancy.invitation.created.v1` carries the role)

## Context

Until this stage a member was added by their user ID (Keycloak's `sub`), which the user read on their
account page and passed on (docs/adr/0024). Inviting by email was deferred for want of a user
directory. The task: invite by email instead, with a token that works once, expires and is stored
hashed; sent through the notification service (Mailpit locally); accepted in the web app; within the
plan's member limit; audited. It replaces adding existing users; nothing else changes.

Questions:

- Where do invitations live, and what is stored of the token?
- Who sends the email, and where is the raw token while it is on its way?
- When is the member limit checked: at invite or at accept?
- How does the accepting user prove the invitation is theirs?
- What do the events carry, given that audit records are append-only?

## Decision

- **Tenancy owns invitations.** A new `invitations` table (tenant id, id, lowercase email, token
  hash, inviter, creation and expiry, accepted and revoked pairs) under row-level security, `ENABLE`
  and `FORCE`, with the tenant policy, as every tenancy table. Operations, guarded like the members
  API (docs/adr/0013): `GET` and `POST /tenants/{id}/invitations` (`tenancy.members.read`, and
  `tenancy.members.manage` to invite), `DELETE /tenants/{id}/invitations/{invitationId}` (manage) to
  withdraw one, which frees its seat.
- **The token is `<tenantId>.<secret>`.** The secret is 32 random bytes (base64url); only its
  SHA-256 hash is stored, unique per tenant. The tenant id in front lets the accepting request open
  the tenant's transaction (row-level security) before it looks the hash up; it is no secret, and a
  forged or altered token finds nothing. An invitation lasts 7 days and works once.
- **Delivery is synchronous, through a service operation of the notification service.** Tenancy
  calls `POST /tenants/{id}/invitation-emails` with its own service token (docs/adr/0034); the
  notification service accepts only `tenancy-service`, renders the email in the inviter's UI locale
  and hands it to SMTP while tenancy waits. It stores nothing. If the email was not sent, tenancy
  withdraws the invitation (reason `not-sent`) and answers 503, so no seat is held by an invitation
  nobody received. Recommended over an event that the notification service consumes and queues
  (its usual way, docs/adr/0021): the raw token would then sit in the outbox, the broker and the
  notification queue, and in the event's payload, which other consumers (audit, append-only) keep.
  Rejected for that reason too: the token in any event.
- **Open invitations hold seats.** At invite, under the tenant row's `FOR UPDATE` lock, the members
  plus the open, unexpired invitations must be below the plan's `members` limit, which entitlement
  answers for the inviter's token (as adds did, docs/adr/0024). Accepting does not ask again, so an
  accepted invitation never fails for want of a seat it was promised. Rejected: checking at accept
  only (an invitee could find the tenant full) and at both (the same, plus a second call). A second
  open invitation to the same address is refused (409).
- **The invited address must be the caller's verified one.** `POST /invitations/accept` with
  `{ token }` needs a signed-in user and no permission: the link is the right. Tenancy compares the
  invitation's address with the token's `email`, which `@workspace/auth` reports only when
  `email_verified` is true. Another address answers 403 and leaves the invitation open; a used,
  withdrawn, expired, unknown or forged token answers 404, alike. A caller who is a member already
  uses the invitation up without a second membership.
- **The member joins without a role**, as an add did (docs/adr/0024): a member gives one in the
  members panel, through access and its rules. Choosing the role at invite time is deferred.
- **Events without addresses.** `tenancy.invitation.created.v1` `{ invitationId, invitedBy,
expiresAt }`, `.accepted.v1` `{ invitationId, subject }`, `.revoked.v1` `{ invitationId,
revokedBy, reason: 'withdrawn' | 'not-sent' }`, each in the outbox with the change. Audit records
  all three; their subject is the inviter, the user who joined, the member who withdrew. No event
  carries the email address: audit records cannot be erased, and the address is personal data.
  Accepting also writes `tenancy.member.added.v1`, which entitlement, access and notification
  already handle.
- **Adding by user ID is removed**: `POST /tenants/{id}/members`, its use case and store method, and
  the web app's form and route. The account page still shows the user ID, by which members and
  activity name a user.
- **The link opens the web app**: `INVITATION_URL?token=…` (tenancy's new setting, https except on
  localhost, without query or fragment; `NOTIFICATION_URL` is the other). The page
  `/invitations/accept` sends a user without a session to login and back, the query kept
  (`safeReturnTo` accepts it; the proxy, which drops queries, does not guard the page). Accepting is
  a button, not the visit, so a mail scanner that opens the link uses nothing up. The page sends no
  `Referer` to another site (`referrer: same-origin`, ADR 0045; it was `no-referrer`, under which
  its own forms posted with `Origin: null`). Query strings are not exported in traces
  (`packages/telemetry` redacts `url.query` and queries in span names); the web app's own log lines carry no URLs (checked in `apps/web/src`).

## Consequences

- An owner invites by address, and nobody passes user IDs around. A user who has no account yet
  needs one first, with the invited address verified: self-service sign-up is Stage 34's.
- Inviting is only as available as the mail server: without it, the invitation is withdrawn and the
  inviter told to try again. Resending an invitation is deferred (withdraw and invite again).
- The invitation is stored before its email is sent. A crash in between, or a withdrawal that fails
  after the email failed, leaves an invitation nobody received holding its seat until it expires;
  the inviter can withdraw it. A lost answer after the mail server took the email withdraws an
  invitation that was delivered: its link then answers that it is no longer valid.
- Tenancy's service token now also reaches the notification service, which could replay it to
  access (docs/adr/0034, amended). Per-service audiences stay deferred.
- Sending is not rate-limited: a member with `tenancy.members.manage` can invite and withdraw in a
  loop and have the product's sender email any address, with the tenant's name in the subject.
  Limits per tenant and per address are deferred; they are a prerequisite of self-service sign-up
  (Stage 34), when anyone can make a tenant. (Amended by ADR 0039: a self-service tenant starts on
  `solo`, whose one seat its owner holds, so it can invite nobody until it buys a plan; the limits
  stay deferred until self-service tenants get a plan with more members.)
- The tenant's name goes into the email without control and invisible format characters, cut to
  the 200 characters the notification service accepts (`emailTenantName`).
- An invitation outlives its inviter's role: a member who is removed or loses
  `tenancy.members.manage` leaves their open invitations valid until they are withdrawn or expire.
- The address check is as strong as Keycloak's `email_verified`. It assumes that changing an
  address resets it, that no identity provider is trusted to vouch for addresses, and that
  administrators do not set it by hand (unverified against Keycloak's documentation). Self-service
  sign-up must turn on email verification.
- The app role may only insert invitations and set the accepted and withdrawn columns; a trigger
  refuses any change to an invitation once used, for every role, and nothing may delete one.
- A plan downgrade cancels no pending invitation: they stay valid and may take the tenant past the
  new limit when accepted, as a downgrade removes no member (docs/adr/0024). Recorded, not changed.
- The raw token exists only in the request that creates it, the call to notification, the SMTP
  session and the email; the database holds its hash. During login the return path, token included,
  is kept in the pending login in Redis, for at most 10 minutes (`PENDING_LOGIN_TTL_MS`); Keycloak
  sees only the callback URL.
- The invited address is stored in tenancy (for the list and the check) for the invitation's life
  and after; deleting old invitations comes with retention.
- Verified by:
  - unit tests in `services/tenancy/test`: the use cases (limit, address, inactive tenant, a failed
    email withdrawn, accept and its refusals), the token format, the mailer adapter (the service
    token, `redirect: 'error'`, non-204 answers), the routes over HTTP, and the configuration;
  - integration tests against PostgreSQL (`postgres-invitation-store.test.ts`): only the hash
    stored, events, seats counted with open invitations and freed by withdrawal and expiry, two
    concurrent invitations at the last seat, a deterministic test that an invitation waits for the
    tenant lock, an inactive or unknown tenant, single use (also two accepts at once), another
    address, expiry, no withdrawal of an expired one, another tenant, row-level security, and the
    app role refused reopening, rewriting or deleting an invitation; `postgres-member-store.test.ts` keeps the removal tests;
  - `services/notification/test`: the operation accepts only tenancy's service token, stores
    nothing, answers 503 when sending fails, and renders both locales; `services/audit` records the
    three events;
  - `apps/web/test`: the BFF's calls, the schemas, the panel, and the accept page's messages;
  - Playwright in `apps/web/e2e/members.spec.ts`: alice invites bob; the link reaches Mailpit; alice
    cannot use it (another address); bob signs in through the link and accepts; the link is used up;
    alice gives bob a role, and the rest of the members flow as before. North's free plan counts
    open invitations as seats and refuses a fourth; withdrawing one frees its seat. The routes
    refuse other origins and malformed requests, and adding by user ID is gone (405).
