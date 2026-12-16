// `node generate-cli.ts <out.css> [theme.json]`: writes the `@theme` block of a theme file (this
// package's tokens.json by default). The web app runs it before `next dev` and `next build`.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { themeCss } from './css.ts';
import { DEFAULT_TOKENS_FILE, readTokens } from './tokens.ts';

const [out, themeFile = DEFAULT_TOKENS_FILE] = process.argv.slice(2);
if (out === undefined) {
  console.error('Usage: generate-cli.ts <out.css> [theme.json]');
  process.exit(2);
}
try {
  const css = themeCss(readTokens(themeFile));
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, css);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
