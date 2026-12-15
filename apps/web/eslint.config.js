import { createConfig } from '@workspace/eslint-config';

export default [
  { ignores: ['.next/**', 'next-env.d.ts', 'test-results/**', 'playwright-report/**'] },
  ...createConfig(import.meta.dirname),
];
