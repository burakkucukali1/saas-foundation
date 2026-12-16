import { createConfig, themeConfig } from '@workspace/eslint-config';

export default [
  { ignores: ['.next/**', 'next-env.d.ts', 'test-results/**', 'playwright-report/**'] },
  ...createConfig(import.meta.dirname),
  // Pages take every visual value from the theme file too (docs/adr/0016).
  themeConfig(['src/app/**/*.tsx']),
];
