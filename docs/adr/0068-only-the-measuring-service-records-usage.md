# 0068. Only the service that measures a meter records its usage

- Status: Accepted
- Date: 2027-01-02
- Amends: [0019](0019-entitlement-and-metering.md) (who may record usage), [0034](0034-service-identities-with-client-credentials.md) (a second kind of service-only operation)

## Context

`POST /tenants/{id}/usage/{meter}` needed the permission `entitlement.usage.record`, which every owner has and can put into a role. Anyone with it could use up the month's quota of their own workspace. Usage is a measurement, and the one measured must not write it. Service identities exist since 0034.

## Decision

- **Each monthly meter names the service that measures it**: `recordedBy` in `services/entitlement/src/domain/catalog.ts`. Recording needs that service's own token (client credentials, 0034). Every other caller gets 403: users whatever their roles, the operator, and other services. (A service that names an unknown meter gets 404, and 422 for a gauge.) The presentation layer identifies the service; the use case decides whether it is the meter's recorder.
- **The permission `entitlement.usage.record` is gone.** The access service is not asked, so no role can give it. The key is never used again.
- **Reading stays as it was**: `entitlement.entitlements.read`.
- The example meter `api-calls` names `gateway`, a service the foundation does not have. Until a product names its own, nobody can record.

Rejected: one identity for all recording services, because one of them could then write the meters of another.

## Consequences

- A product whose services record usage with the user's token must give each of them a Keycloak client `<service>-service` (0034), name it in the catalog, and send that token.
- The calling service is trusted with the tenant in the path, as in 0034.
- A role that names the removed permission keeps its other permissions. The access API lists the old one in `unknownPermissions`; the roles page still counts it, shows it to readers as another permission, and drops it at the next save. A role that had only this one allows nothing.
- Upgrade order, for a product that records usage: create the Keycloak client and set `recordedBy`, replace entitlement, replace the recording service right after it, then access and the web app. Between the two replacements recordings are refused and must be tried again. The foundation itself records nothing, so a product without a recorder has no gap.
- Tests: `services/entitlement/test/http.test.ts` (403 for the owner, a member, another service and the operator) and `entitlements.test.ts`.
