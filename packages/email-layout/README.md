# @workspace/email-layout

The one layout of every email (docs/adr/0048): product name, card, heading, texts, one button with its link in full, footer. It gives HTML and plain text for the same content.

- `renderEmailLayout(document, { productName, tokens })`: `document` (`EmailDocument`) is plain text only; every value is escaped, so none becomes markup. The colours, sizes and corners come from the theme file (`@workspace/design-tokens`), with the dark colours for mail clients that support them. No images, and nothing is loaded from elsewhere.
- `src/keycloak.ts` (used by its CLI only): the templates of the Keycloak email theme `infra/keycloak/themes/app/email`, made from the same layout. `pnpm keycloak:theme` writes them; a test fails while they are out of date. Their texts are in the theme's `messages/`.

Used by the notification service's email adapters and by the Keycloak theme.
