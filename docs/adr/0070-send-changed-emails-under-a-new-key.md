# 0070. An email whose text changed goes out under a new idempotency key, if it may arrive twice

- Status: Accepted
- Date: 2027-01-02
- Amends: [0048](0048-email-provider-port-and-resend.md) (retryable or permanent)

## Context

Every attempt of an email has the same idempotency key. Resend refuses a key that it saw with other content within 24 hours (409 `invalid_idempotent_request`). That happens when the answer to an attempt was lost and the next attempt is made by a new version of the service, which writes the email a little differently. The email was then given up at once, as a permanent failure.

It is not known in that moment whether the first attempt reached its reader.

## Decision

- The sender sends such an email once more at once, under a key made from the old key and the new content. Later attempts of the same content have the same keys, so Resend still sends the new text only once.
- Only for emails that are marked `repeatable`: all queued ones, which are the notifications, the welcome email and the security notices. They inform, and a second copy does no harm. 0021 promises "at least once" for them anyway.
- The invitation is not marked. Its link is a secret that is used once, and its three tries come from one process and carry the same content. The conflict would be a bug there.

Rejected: put the content into every key. Each new version would then send every email that is being retried a second time, also when Resend would have said that it has it.

## Consequences

- After an update of the service a reader can get one email twice, in the old and in the new text. Before, they might have got none.
- One attempt can take two requests, so up to 20 seconds instead of 10. That is inside the transaction that holds the email, which PostgreSQL ends after 60.
- SMTP has no keys and is not affected.
- Tests: `services/notification/test/email-senders.test.ts`, against a stand-in that keeps keys as Resend documents it. `pnpm resend:check` has a case against the real Resend; it was not run for this stage.
