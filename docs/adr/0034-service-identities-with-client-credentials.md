# 0034. Services call each other with their own identity: Keycloak client credentials

- Status: Accepted
- Date: 2026-12-28
- Amends: docs/adr/0031 (who may reserve a member's removal), docs/adr/0024 (removing a member needs only `tenancy.members.manage`), docs/adr/0013 (a second kind of caller, checked in presentation)
- Amended by: docs/adr/0035 (tenancy's token also reaches the notification service), docs/adr/0038 (a second client, `operator-service`, for the operator's actions), docs/adr/0050 (a third client, `notification-service`, for Keycloak's admin API only), docs/adr/0052 (a fourth client, `directory-service`, for reading the names of members only), docs/adr/0053 (`notification-service` may also read events), [0068](0068-only-the-measuring-service-records-usage.md) (a service-only operation in entitlement), [0069](0069-unsubscribe-links-and-emails-that-end-with-the-permission.md) (a fifth client, `notifier-service`, and a service-only operation in access)

## Context

Until now every call between services carried the signed-in user's token. A service could not
prove it was itself. That left the reservation endpoint of docs/adr/0031 (`POST
/v1/tenants/{id}/removals`) open to anyone holding `access.assignments.manage`. Such a caller could
pass any version, and one far ahead of tenancy's sequence made every later membership event of that
subject stale ("the caller picks the version", accepted in docs/adr/0031).

The stage's acceptance criteria:

- services call each other with their own identity, separate from user tokens;
- service-only endpoints require it and reject user tokens;
- the local Keycloak realm gets the clients.

## Decision

**Each calling service is a confidential Keycloak client, `<service>-service`, that gets its
tokens with the OAuth 2.0 client credentials grant.** The first one is `tenancy-service`.

- **The client** (in `infra/keycloak/realms/saas-foundation-realm.json`):
  - confidential, with service accounts on;
  - every user flow off: standard, implicit, password, device and CIBA;
  - an audience mapper for `api`, so the token passes the same verification as a user's
    (`@workspace/auth`: signature, issuer, audience, expiry);
  - its secret is `${TENANCY_CLIENT_SECRET}`, which Keycloak fills in from its environment.
- **Recognizing a service** (`callingService` in `@workspace/auth`): a token belongs to service `s`
  only if `azp` is `s-service` and `preferred_username` is `service-account-s-service`. Keycloak
  sets that username for a client's service account. A user's token cannot carry that `azp`:
  the client offers no user flow, so no user can sign in through it. An integration test checks
  both claims, and that the password and device grants are refused, against a real Keycloak.
  `pnpm infra:up` refuses a service client in the realm file that has any user flow or token
  exchange on, and writes those flags out, so an existing realm gets them off too.
- **A service-only endpoint** calls `requireCallingService(response, 'tenancy')` in its handler.
  Any other token gets 403, also a user's that holds every permission, and also another
  service's. (The body is checked first, so a malformed one gets 400 from any caller.) The check sits in presentation, next to authentication, and the use case takes no
  caller.
- **Getting tokens** (`clientCredentialsTokens` in `@workspace/auth`):
  - it posts to the issuer's token endpoint, with the secret in the form body
    (`client_secret_post`), no redirects and a time limit;
  - it parses the answer with Zod;
  - it caches the token until its expiry minus 30 s (or half its lifetime, if shorter), and
    calls made at the same time share one request;
  - a failure is a `ServiceTokenUnavailableError`, which tenancy reports as 503.
- **Who uses which token.** A call made for a user keeps the user's token, so the callee
  still checks that user's permission: tenancy's decisions and its member-limit check. Only the
  step that is the service's own act, the reservation, uses the service token. Tenancy first
  checks the user's `tenancy.members.manage`.
- **Configuration.** The service reads `SERVICE_CLIENT_SECRET`. Its client id is fixed,
  `<SERVICE_NAME>-service`, because the callee recognizes the service by it. Locally:
  - `pnpm env:init` generates `TENANCY_CLIENT_SECRET` in `.env`;
  - compose passes it to Keycloak, and `pnpm web:dev` / `pnpm web:e2e` pass it to tenancy;
  - `pnpm infra:up` creates or updates the service clients in an existing realm (`kcadm`, the
    secret on stdin), so no `pnpm infra:reset` is needed.

  Elsewhere the secret comes from the deployment's secret store (docs/adr/0018).

Recommended over:

- **Token exchange** (RFC 8693). It narrows a user's token for one callee, but proves nothing about
  the calling service. Keycloak's support is newer and needs more configuration per client.
- **Mutual TLS between services.** It needs a certificate authority and certificates for every
  service and every environment. The local stack and the tests have neither.
- **A shared static key per endpoint.** It needs its own checking code and rotation, has no expiry,
  and is easier to leak into logs than a short-lived signed token.

## Consequences

- Only tenancy can reserve a removal, so the "caller picks the version" risk of docs/adr/0031 is
  closed.
- **Behaviour change.** Removing a member no longer needs `access.assignments.manage` in access;
  `tenancy.members.manage` is enough. The BFF still takes a member's roles away first, which needs
  `access.assignments.manage`. Removing a member who holds no role (for example the BFF's rollback
  of a member it could not give a role) now works with `tenancy.members.manage` alone.
- A service token carries the shared `api` audience, as user tokens do (docs/adr/0013). Another
  service that received it could replay it to access, but `callingService` still names tenancy, so
  it gains nothing beyond what tenancy may do. That is still a reservation in any tenant at any
  version (the frozen subject of docs/adr/0031), so a leaked tenancy token or secret reopens that
  risk until the token expires or the secret is rotated. Tenancy sent the token only to access
  until Stage 30; since docs/adr/0035 it also sends it to the notification service (invitation
  emails), so a compromised notification service could replay it to access too. Per-service
  audiences stay deferred.
- A service token names no tenant. A service-only endpoint takes the tenant from its path, and it
  trusts the calling service with it.
- New service clients are added in the realm file and in the service's entry in
  `tooling/scripts/src/web/local-services.ts`.
- Other services that act on their own behalf still have no client: the notification dispatcher
  (docs/adr/0021) and usage recording (docs/adr/0019). They are deferred, because each needs its
  own endpoint and rule. (Usage recording has its rule since 0068; a product adds the client. The notification service
  has one since 0069.)
- A copied product has to run `pnpm env:init` and `pnpm infra:up` once after pulling this change.
  Tenancy refuses to start without `SERVICE_CLIENT_SECRET`.
- Verified by:
  - `packages/auth/test-integration/keycloak.test.ts` against a real Keycloak:
    - the client gets a token that `callingService` names `tenancy`;
    - a route guarded with `requireCallingService` answers 204 to it and 403 to a user's token;
    - a user's token is not a service's;
    - a wrong secret is refused;
    - the password and device grants are refused (`unauthorized_client`);
  - unit tests:
    - `packages/auth/test` for the token cache and the claims;
    - `services/access/test/http.test.ts`: 403 for the owner, a stranger and another service,
      after which nothing is reserved;
    - `services/tenancy/test` for the service token on the reservation and a refusal reported
      as 503;
    - `tooling/scripts/test` for the realm's service clients (any user flow, device, CIBA or
      token exchange on is refused) and the local environment;
    - `services/tenancy/test/http.test.ts`: a caller without `tenancy.members.manage` gets 403,
      and no reservation is asked for;
  - `pnpm web:e2e`: removing a member end to end, with the real service token.
