# 0066. Plan and billing events name who acted, and an invitation its role

- Status: Accepted
- Date: 2027-01-02
- Amends: [0019](0019-entitlement-and-metering.md) (`plan.changed` has an actor), [0020](0020-audit-records.md) (who a plan or subscription record is about), [0035](0035-invite-members-by-email.md) (the created event carries the role), [0037](0037-billing-and-the-payment-provider-port.md) (ending and resuming happen under the tenant's lock), [0061](0061-an-activity-page-that-says-who-did-what.md) (four new kinds of sentences)

## Context

`entitlement.plan.changed.v1` and `billing.subscription.changed.v1` did not say who acted, so the activity page could only say "The plan changed". The event of a new invitation did not say which role it offers.

## Decision

**An `actor` in both events**, one shape in `packages/contracts/src/actor-v1.ts`:

- `{ kind: 'user', subject }`: a user, by their verified token;
- `{ kind: 'operator', operator }`: an operator, by the name their own events give (today the client `operator-service`; `entitlement-cli` for the break-glass command on the server);
- `{ kind: 'system' }`: no person is known to the service.

The field is optional in the contract, as [0052](0052-members-with-names-and-a-role-on-the-invitation.md) allows for version 1, because events from before lack it. The code that makes the events requires it, so no new event is without one.

**Who is named:**

| Change                                                   | Actor                                        |
| -------------------------------------------------------- | -------------------------------------------- |
| The plan, by `pnpm cli plan change`                      | the operator                                 |
| The plan, by a change of the subscription                | the actor of that change                     |
| The subscription, ended or kept in the app               | the user                                     |
| The subscription, by a webhook or a read before checkout | the system: the payment provider reported it |

**A purchase is the system's too**, as is what someone does in the provider's portal. Both happen on the provider's pages, which do not tell billing who was there. The user who started a checkout need not be the one who paid, so naming them would be a guess.

**Ending and resuming run under the tenant's lock.** Billing asked the provider first and took the lock after. The provider's webhook could come between, and would have recorded the user's change as the system's. Now the lock comes first, and the webhook waits. Billing already read from the provider under this lock. The user is named only if what they asked for is all that changed. If the read also finds another change that billing missed, such as the plan, the whole event is the system's: a wrong name in the audit trail would stay for good.

**`tenancy.invitation.created.v1` has an optional `role`**, by key or id, as in `tenancy.member.added.v1`. The web app shows the role's name of today. If the role was deleted since, the sentence leaves it out.

Rejected: an actor in the envelope of every event, as in 0061; a new version of each event, since an optional field is enough.

## Consequences

- **Upgrade order.** Payloads are strict, so consumers come first: audit and notification; then entitlement; then billing and tenancy; then the web app. In another order the events end in the dead letters: plan changes are missing from the trail, or a paid subscription does not change the plan. Going back is the reverse, once the queues are empty.
- Records from before name nobody, and keep their old sentences.
- The page shows an operator as "Support". The audit API has the name.
- Ending and resuming make two calls to the provider under the lock, so a slow Stripe can hold the lock and a database connection for about 20 seconds, not 10. A webhook that waits over 5 seconds fails and is delivered again; the web app gives up after 10 seconds, and the change may still be made.
- If anything fails after the provider made the change, the user gets an error and the webhook records the change as the system's.
