import { themeVariables } from './css.ts';
import type { Tokens } from './tokens.ts';

// The stylesheet of the Keycloak login theme (infra/keycloak/themes/app/login), so the sign-in
// page shares the app's theme file (docs/adr/0026). The theme extends Keycloak's `keycloak.v2`
// theme, which is PatternFly 5: this sheet defines the theme's variables and points PatternFly's
// global variables at them. Keycloak loads it after PatternFly, so on `:root` it wins.

/** PatternFly 5 global variables and the theme variable each one takes. */
const PATTERNFLY_GLOBALS: readonly [patternfly: string, theme: string][] = [
  ['--pf-v5-global--FontFamily--text', '--font-sans'],
  ['--pf-v5-global--FontFamily--heading', '--font-sans'],
  ['--pf-v5-global--FontFamily--monospace', '--font-mono'],
  ['--pf-v5-global--Color--100', '--color-foreground'],
  ['--pf-v5-global--Color--200', '--color-muted-foreground'],
  // PatternFly's text for light surfaces (form selects use it); the surfaces follow the theme.
  ['--pf-v5-global--Color--dark-100', '--color-foreground'],
  ['--pf-v5-global--Color--dark-200', '--color-muted-foreground'],
  ['--pf-v5-global--BackgroundColor--100', '--color-card'],
  ['--pf-v5-global--BackgroundColor--200', '--color-muted'],
  ['--pf-v5-global--BackgroundColor--light-100', '--color-card'],
  ['--pf-v5-global--BorderColor--100', '--color-border'],
  ['--pf-v5-global--BorderColor--200', '--color-input'],
  ['--pf-v5-global--BorderColor--300', '--color-border'],
  ['--pf-v5-global--BorderColor--400', '--color-input'],
  ['--pf-v5-global--primary-color--100', '--color-primary'],
  ['--pf-v5-global--primary-color--200', '--color-primary'],
  ['--pf-v5-global--link--Color', '--color-primary'],
  ['--pf-v5-global--link--Color--hover', '--color-primary'],
  ['--pf-v5-global--active-color--100', '--color-ring'],
  ['--pf-v5-global--danger-color--100', '--color-destructive'],
  ['--pf-v5-global--danger-color--200', '--color-destructive'],
  ['--pf-v5-global--BorderRadius--sm', '--radius-md'],
  ['--pf-v5-global--FontWeight--normal', '--font-weight-normal'],
  ['--pf-v5-global--FontWeight--bold', '--font-weight-semibold'],
  ['--keycloak-card-top-color', '--color-primary'],
];

/** The rules that are not variables: the page, the logo area and the focus ring. */
const RULES = `.login-pf body {
  background: var(--color-background);
  color: var(--color-foreground);
  font-family: var(--font-sans);
}

.pf-v5-c-login__main {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  box-shadow: none;
}

/* Text on primary buttons, in every state. */
.pf-v5-c-button {
  --pf-v5-c-button--m-primary--Color: var(--color-primary-foreground);
  --pf-v5-c-button--m-primary--hover--Color: var(--color-primary-foreground);
  --pf-v5-c-button--m-primary--focus--Color: var(--color-primary-foreground);
  --pf-v5-c-button--m-primary--active--Color: var(--color-primary-foreground);
}

/* The logo area: the theme's logo (a mask, in the primary colour) above the realm's display name. */
#kc-header-wrapper {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: calc(var(--spacing) * 3);
  color: var(--color-foreground) !important;
  font-size: var(--text-xl);
  line-height: var(--text-xl--line-height);
  font-weight: var(--font-weight-semibold);
  letter-spacing: normal;
  text-transform: none;
}

#kc-header-wrapper::before {
  content: '';
  display: block;
  width: calc(var(--spacing) * 12);
  height: calc(var(--spacing) * 12);
  background: var(--color-primary);
  mask: url('../img/logo.svg') no-repeat center / contain;
}

:focus-visible {
  outline: 2px solid var(--color-ring);
  outline-offset: 2px;
}
`;

/**
 * The login theme's stylesheet for a theme file: the light colours, and the dark ones on a dark
 * system (docs/adr/0046). The app's own choice of light or dark lives in its browser storage, which
 * Keycloak's page cannot read, so the login page follows the system. Keycloak's own dark mode stays
 * off (`darkMode=false`), so PatternFly's dark styles never mix in.
 */
export function keycloakLoginCss(tokens: Tokens): string {
  const variables = themeVariables(tokens).map(([name, value]) => `  ${name}: ${value};`);
  const dark = Object.entries(tokens.colorDark).map(
    ([name, value]) => `    --color-${name}: ${value};`,
  );
  const globals = PATTERNFLY_GLOBALS.map(([name, theme]) => `  ${name}: var(${theme});`);
  return [
    '/* Generated from the theme file by @workspace/design-tokens (pnpm keycloak:theme). Do not edit. */',
    ':root {',
    ...variables,
    '  color-scheme: light;',
    '',
    ...globals,
    '}',
    '',
    '@media (prefers-color-scheme: dark) {',
    '  :root {',
    ...dark,
    '    color-scheme: dark;',
    '  }',
    '}',
    '',
    RULES,
  ].join('\n');
}
