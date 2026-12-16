import { createConfig, themeConfig } from '@workspace/eslint-config';

// The theme rule applies to the components only: tests may name literal values to compare with.
export default [...createConfig(import.meta.dirname), themeConfig(['src/**/*.ts', 'src/**/*.tsx'])];
