---
'@workspace/email-layout': minor
'@workspace/notification-service': minor
'@workspace/scripts': minor
'@workspace/tenancy-service': patch
'@workspace/testing': patch
'@workspace/web': patch
---

Every email goes through one provider port in the notification service (docs/adr/0048): Resend when
`RESEND_API_KEY` is set, SMTP otherwise, with Mailpit as the local default. All emails share one HTML
and plain-text layout (`@workspace/email-layout`), which also generates Keycloak's email theme.
System emails are queued with their state; an email the provider refuses is given up at once, any
other failure is retried with backoff. New emails: two-factor authentication enabled and disabled,
recovery codes regenerated. Keycloak sends through the same provider.
