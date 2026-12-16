// Shared ESLint flat config for every workspace package.
// Usage in a package's eslint.config.js:
//   import { createConfig } from '@workspace/eslint-config';
//   export default createConfig(import.meta.dirname);
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { themePlugin } from './theme-rule.js';

export { noLiteralStyles, themePlugin } from './theme-rule.js';

/**
 * @param {string} tsconfigRootDir Absolute directory of the package (import.meta.dirname).
 * @returns {import('typescript-eslint').ConfigArray}
 */
export function createConfig(tsconfigRootDir) {
  return tseslint.config(
    { ignores: ['dist/**', 'coverage/**', 'node_modules/**', '**/*.d.ts'] },
    js.configs.recommended,
    {
      rules: {
        eqeqeq: ['error', 'always'],
        'no-console': 'off',
      },
    },
    {
      files: ['**/*.ts', '**/*.tsx'],
      extends: [...tseslint.configs.strictTypeChecked, ...tseslint.configs.stylisticTypeChecked],
      languageOptions: {
        parserOptions: { projectService: true, tsconfigRootDir },
        globals: { ...globals.node },
      },
      rules: {
        '@typescript-eslint/consistent-type-imports': 'error',
        '@typescript-eslint/no-floating-promises': 'error',
        '@typescript-eslint/explicit-module-boundary-types': 'error',
        '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      },
    },
    {
      files: ['**/*.js', '**/*.mjs'],
      languageOptions: { globals: { ...globals.node } },
    },
    prettier,
  );
}

/**
 * The theme rule (theme-rule.js) for component sources: add it after createConfig in packages whose
 * components must take every visual value from the theme file, such as packages/ui.
 * @param {string[]} [files] Globs of the component sources.
 * @returns {import('eslint').Linter.Config}
 */
export function themeConfig(files = ['src/**/*.ts', 'src/**/*.tsx']) {
  return {
    files,
    plugins: { theme: themePlugin },
    rules: { 'theme/no-literal-styles': 'error' },
  };
}
