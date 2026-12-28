---
'@workspace/scripts': minor
---

`pnpm project:init` renames the display name (`--display-name`) and every spelling of the name, and
the local services and the web app carry the name as OpenTelemetry's `service.namespace`;
`pnpm copy:drill` fails on any old name left (docs/adr/0032).
