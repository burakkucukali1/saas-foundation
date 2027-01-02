# Documentation

## Handbook

Read in this order if you are new to the repository:

1. [Getting started](getting-started.md): prerequisites, first-time setup, ports, local users, starting and stopping, troubleshooting.
2. [Running and checking](running-and-checking.md): each piece of infrastructure, health checks, following a request through logs, traces and metrics, the dashboard and alerts, and every `pnpm` command.
3. [Architecture](architecture.md): layout, packages and services, layers and their rules, request and event flow, tenant isolation, authentication, authorization, observability, and the strategies behind them.
4. [Using the foundation](using-the-foundation.md): starting a product from a copy, adding a service, permission, event, migration, page, locale or theme change, keeping a copy in step, and what is deferred.
5. [Glossary](glossary.md): the terms used everywhere else.
6. [Future work](future-work.md): what to do later, when the product needs it.

## Decisions

[Architecture decision records](adr/), one per decision. The handbook summarizes each and links to it.

| ADR                                                                            | Decision                                                                                 |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| [0000](adr/0000-template.md)                                                   | Template for new ADRs                                                                    |
| [0001](adr/0001-record-architecture-decisions.md)                              | Record architecture decisions                                                            |
| [0002](adr/0002-monorepo-and-toolchain.md)                                     | Monorepo and toolchain                                                                   |
| [0003](adr/0003-distribute-foundation-by-copy.md)                              | Distribute the foundation by copy                                                        |
| [0004](adr/0004-phase-1-architecture-baseline.md)                              | Phase 1 architecture baseline                                                            |
| [0005](adr/0005-local-infrastructure.md)                                       | Local infrastructure                                                                     |
| [0006](adr/0006-backend-core-packages.md)                                      | Backend core packages                                                                    |
| [0007](adr/0007-service-template.md)                                           | Service template                                                                         |
| [0008](adr/0008-redis.md)                                                      | Redis                                                                                    |
| [0009](adr/0009-authentication.md)                                             | Authentication                                                                           |
| [0010](adr/0010-tenancy-and-row-level-security.md)                             | Tenancy and row-level security                                                           |
| [0011](adr/0011-data-backfills-under-row-level-security.md)                    | Data backfills under row-level security                                                  |
| [0012](adr/0012-messaging-outbox-inbox-and-dead-letters.md)                    | Messaging: outbox, inbox and dead letters                                                |
| [0013](adr/0013-access-and-authorization.md)                                   | Access and authorization                                                                 |
| [0014](adr/0014-stage-pull-requests-and-merges.md)                             | Stage pull requests and merges                                                           |
| [0015](adr/0015-tenant-provisioning-saga-and-silo-placement.md)                | Tenant provisioning saga and silo placement                                              |
| [0016](adr/0016-frontend-foundation.md)                                        | Frontend foundation                                                                      |
| [0017](adr/0017-observability-end-to-end.md)                                   | Observability end to end                                                                 |
| [0018](adr/0018-releases-images-and-secret-sources.md)                         | Releases, images and secret sources                                                      |
| [0019](adr/0019-entitlement-and-metering.md)                                   | Entitlement and metering                                                                 |
| [0020](adr/0020-audit-records.md)                                              | Audit records                                                                            |
| [0021](adr/0021-notifications.md)                                              | Notifications                                                                            |
| [0022](adr/0022-editor-resolution-of-the-service-template.md)                  | Editor resolution of the service template                                                |
| [0023](adr/0023-role-editing-and-the-permission-choice.md)                     | Role editing and the permission choice                                                   |
| [0024](adr/0024-tenant-members-through-tenancy.md)                             | Tenant members through tenancy                                                           |
| [0025](adr/0025-app-layout-and-viewer-preferences.md)                          | App layout and viewer preferences                                                        |
| [0026](adr/0026-keycloak-login-theme.md)                                       | Keycloak login theme                                                                     |
| [0027](adr/0027-error-reporting-with-sentry.md)                                | Error reporting with Sentry                                                              |
| [0028](adr/0028-optional-export-to-grafana-cloud.md)                           | Optional export to Grafana Cloud                                                         |
| [0029](adr/0029-template-versions-in-a-pnpm-catalog-and-delivery-checks.md)    | Template versions in a pnpm catalog, and delivery checks                                 |
| [0030](adr/0030-deleting-merged-stage-branches.md)                             | Deleting merged stage branches                                                           |
| [0031](adr/0031-reserve-member-removals-to-keep-the-last-owner.md)             | Reserving a member's removal, so a tenant keeps an owner                                 |
| [0032](adr/0032-complete-project-rename.md)                                    | Renaming every spelling of the project, its display name and its telemetry namespace     |
| [0033](adr/0033-test-load-and-time-limits.md)                                  | Bounding the test runs' load, time limits that fit the work, no retries                  |
| [0034](adr/0034-service-identities-with-client-credentials.md)                 | Services call each other with their own identity: Keycloak client credentials            |
| [0035](adr/0035-invite-members-by-email.md)                                    | Members are invited by email, with a single-use link                                     |
| [0036](adr/0036-role-changes-before-and-after.md)                              | Role changes with their before and after, as a version 2 event next to version 1         |
| [0037](adr/0037-billing-and-the-payment-provider-port.md)                      | Billing: a payment provider port, a fake and Stripe, webhooks that set the plan          |
| [0038](adr/0038-operator-actions-as-a-service-client.md)                       | Operator actions in `pnpm cli`, as a service client of their own, each one audited       |
| [0039](adr/0039-self-service-tenants.md)                                       | A user without a tenant makes one through `POST /tenants`, over the provisioning saga    |
| [0040](adr/0040-language-switch-applies-on-pick-and-one-local-origin.md)       | Picking a language applies it, and the local app has one origin                          |
| [0041](adr/0041-shadcn-components-from-the-theme-file.md)                      | shadcn/ui components, themed from the theme file                                         |
| [0042](adr/0042-public-pages-and-the-app-area.md)                              | Public pages and the signed-in app area                                                  |
| [0043](adr/0043-dark-and-light-mode.md)                                        | Dark and light mode                                                                      |
| [0044](adr/0044-language-menu.md)                                              | The language switcher is a menu                                                          |
| [0045](adr/0045-return-path-keeps-the-query.md)                                | The language switch keeps the query string, for same-origin paths only                   |
| [0046](adr/0046-the-system-colour-scheme-without-javascript.md)                | Without JavaScript the pages follow the system's colour scheme                           |
| [0047](adr/0047-open-menus-error-boundaries-and-current-image-packages.md)     | Open menus and error boundaries tested in place; image packages brought up to date       |
| [0048](adr/0048-email-provider-port-and-resend.md)                             | Every email through one provider port, Resend or SMTP, in one layout                     |
| [0049](adr/0049-toasts-and-problem-codes.md)                                   | Results of actions as toasts; problems with a code                                       |
| [0050](adr/0050-settings-area-and-the-account-in-keycloak.md)                  | One settings area; Keycloak keeps the profile and sends the password email               |
| [0051](adr/0051-app-frame-with-the-shadcn-sidebar.md)                          | The app's frame: shadcn/ui's sidebar, a user menu and flags                              |
| [0052](adr/0052-members-with-names-and-a-role-on-the-invitation.md)            | Members shown by name, and a role on the invitation                                      |
| [0053](adr/0053-two-factor-authentication-in-keycloak.md)                      | Two-factor authentication stays in Keycloak; the app shows it and turns it off           |
| [0054](adr/0054-one-look-and-the-word-workspace.md)                            | One look for every page, and the word "workspace"                                        |
| [0055](adr/0055-one-keycloak-at-a-time-in-ci.md)                               | CI's integration job starts one Keycloak at a time                                       |
| [0056](adr/0056-every-text-in-english-german-and-turkish.md)                   | Every text a user reads exists in English, German and Turkish                            |
| [0057](adr/0057-one-owner-and-what-every-member-may-read.md)                   | One owner per workspace, and what every member may read                                  |
| [0058](adr/0058-pages-for-members-roles-and-activity-and-one-gate.md)          | Pages for members, roles and activity; one gate hides what the user may not do           |
| [0059](adr/0059-icon-buttons-with-tooltips-in-the-members-table.md)            | Icon buttons with tooltips in the members table                                          |
| [0060](adr/0060-role-names-and-permission-labels-in-every-language.md)         | A role's key and names per language; labels for permissions                              |
| [0061](adr/0061-an-activity-page-that-says-who-did-what.md)                    | Who did what, in sentences, on the activity page                                         |
| [0062](adr/0062-members-roles-and-activity-in-the-sidebar.md)                  | Members, Roles and Activity in the sidebar, not in the settings                          |
| [0063](adr/0063-audit-records-in-the-order-of-the-events.md)                   | Audit records are read by when the events happened                                       |
| [0064](adr/0064-the-viewer-in-the-sidebar-and-in-other-tabs.md)                | The sidebar's permissions come with the page; another user's sign-in reloads the tabs    |
| [0065](adr/0065-event-type-in-the-inbox-key-and-a-size-limit-at-the-broker.md) | The event type in the inbox key; a size limit at the broker                              |
| [0066](adr/0066-who-acted-in-plan-and-billing-events.md)                       | Plan and billing events name who acted; an invitation its role                           |
| [0067](adr/0067-membership-in-every-decision-and-checks-with-their-write.md)   | No permission without a membership, and a change with its check in one transaction       |
| [0068](adr/0068-only-the-measuring-service-records-usage.md)                   | Only the service that measures a meter records its usage                                 |
| [0069](adr/0069-unsubscribe-links-and-emails-that-end-with-the-permission.md)  | Unsubscribe links in notification emails, which also end with the permission             |
| [0070](adr/0070-send-changed-emails-under-a-new-key.md)                        | An email whose text changed goes out under a new idempotency key, if it may arrive twice |

## History

[Stage log](stage-log.md): what each construction stage changed, decided and deferred. `CHANGELOG.md` at the root lists released versions.
