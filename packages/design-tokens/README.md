# @workspace/design-tokens

The single theme file of the frontend (docs/adr/0016): `tokens.json`. Change its values to restyle every component; its keys are fixed.

- `readTokens(file?)` / `parseTokens(value)`: the theme, parsed with Zod. Colors are `#rrggbb`, lengths `rem`, weights `100`–`900`, fonts plain lists, so the file cannot inject CSS.
- `themeCss(tokens)`: shadcn/ui's CSS variables in `:root` (`--background`, `--primary`, …; docs/adr/0041), the dark colours (`colorDark`) as the same variables in `.dark` (docs/adr/0043) and, on a dark system, on `:root:not(.light)` (docs/adr/0046), with `color-scheme` for each set, and Tailwind CSS v4's `@theme inline` block, which maps them to `--color-*` and holds the other tokens. It starts with `--*: initial`, so Tailwind's own palette and scales are gone and only tokens exist. The colour keys are shadcn's names.
- `ColorToken`, `RadiusToken`, `TextToken`, `Tokens`: types from the schema.
- `node src/generate-cli.ts <out.css> [theme.json]`: writes the block; the web app runs it before `next dev` and `next build`.
- `src/keycloak.ts` `keycloakLoginCss(tokens)` (not exported from the index: only its CLI uses it): the stylesheet of the Keycloak login theme (docs/adr/0026): the same variables, the dark colours on a dark system (docs/adr/0046), with PatternFly's pointed at them. `pnpm keycloak:theme` (`src/keycloak-cli.ts`) writes `infra/keycloak/themes/app/login/resources/css/app.css`; a test fails while that file is out of date.
