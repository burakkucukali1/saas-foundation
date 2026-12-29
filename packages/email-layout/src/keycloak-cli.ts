// `node keycloak-cli.ts <email theme folder>`: writes the Keycloak email theme's templates.
// `pnpm keycloak:theme` runs it; a test fails while the committed ones differ (docs/adr/0048).
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { readTokens } from '@workspace/design-tokens';
import { keycloakEmailTemplates } from './keycloak.ts';

const [out] = process.argv.slice(2);
if (out === undefined) {
  console.error('Usage: keycloak-cli.ts <email theme folder>');
  process.exit(2);
}
for (const [file, template] of Object.entries(keycloakEmailTemplates(readTokens()))) {
  const target = path.join(out, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, template);
}
