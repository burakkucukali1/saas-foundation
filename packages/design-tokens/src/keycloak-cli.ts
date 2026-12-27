// `node keycloak-cli.ts <out.css> [theme.json]`: writes the Keycloak login theme's stylesheet for
// a theme file (this package's tokens.json by default). `pnpm keycloak:theme` runs it; a test
// fails while the committed stylesheet differs from the theme file (docs/adr/0026).
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { keycloakLoginCss } from './keycloak.ts';
import { DEFAULT_TOKENS_FILE, readTokens } from './tokens.ts';

const [out, themeFile = DEFAULT_TOKENS_FILE] = process.argv.slice(2);
if (out === undefined) {
  console.error('Usage: keycloak-cli.ts <out.css> [theme.json]');
  process.exit(2);
}
try {
  const css = keycloakLoginCss(readTokens(themeFile));
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, css);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
