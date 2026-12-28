---
'@workspace/web': patch
---

The language switcher works as a viewer uses it (docs/adr/0040): picking a language applies it (from
the keyboard, Enter does), and the button stays for the keyboard and for browsers without
JavaScript. Locally, `http://127.0.0.1:<port>` redirects to the `localhost` base URL, whose cookies
and Origin checks the app uses; before, the switcher was refused there (403).
