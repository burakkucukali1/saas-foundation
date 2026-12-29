---
'@workspace/access-service': minor
'@workspace/design-tokens': minor
'@workspace/http': minor
'@workspace/tenancy-service': minor
'@workspace/ui': minor
'@workspace/web': minor
'@workspace/web-core': minor
---

The results of actions are shown as toasts (Sonner through shadcn/ui, docs/adr/0049): success,
warning and error, in every language, light and dark, closed by themselves, by a button or by the
keyboard. One helper maps a failed request to a localized reason. A problem may carry a `code` that
tells it from others with the same status; the tenancy service sends `already-invited`,
`daily-limit`, `plan-limit`, `slug-taken` and `has-tenant`, the access service `last-owner` and
`name-taken`. The theme file gains the colours `success` and `warning`: a copy
adds both to `color` and `colorDark`.
