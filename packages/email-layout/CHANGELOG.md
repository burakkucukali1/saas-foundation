# @workspace/email-layout

## 1.0.0

### Minor Changes

- 5df1ec8: Every email goes through one provider port in the notification service (docs/adr/0048): Resend when
  `RESEND_API_KEY` is set, SMTP otherwise, with Mailpit as the local default. All emails share one HTML
  and plain-text layout (`@workspace/email-layout`), which also generates Keycloak's email theme.
  System emails are queued with their state; an email the provider refuses is given up at once, any
  other failure is retried with backoff. New emails: two-factor authentication enabled and disabled,
  recovery codes regenerated. Keycloak sends through the same provider.

### Patch Changes

- Updated dependencies [35135e4]
- Updated dependencies [ebd2492]
- Updated dependencies [ab2ea76]
- Updated dependencies [6b79aac]
- Updated dependencies [ffa7fee]
- Updated dependencies [0fb1054]
  - @workspace/design-tokens@1.0.0
