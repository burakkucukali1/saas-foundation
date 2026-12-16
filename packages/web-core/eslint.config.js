import { createConfig, themeConfig } from '@workspace/eslint-config';

// Its components take every visual value from the theme file too (docs/adr/0016).
export default [...createConfig(import.meta.dirname), themeConfig(['src/**/*.tsx'])];
