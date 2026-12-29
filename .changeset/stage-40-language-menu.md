---
'@workspace/web': minor
---

The header's language switcher is a shadcn/ui menu with the language icon and the current
language's name, in both layouts (docs/adr/0044). Picking a language still posts the same form, and
browsers without JavaScript get the previous select and button.
