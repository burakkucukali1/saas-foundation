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

/* The username on the second page of a sign-in: PatternFly's grey is for light pages only. */
.pf-v5-c-form-control.pf-m-readonly {
  background-color: var(--color-muted);
}

/* "Restart login" beside it: Keycloak opens this tooltip to the right, off a phone's screen. */
.kc-login-tooltip .kc-tooltip-text {
  top: auto;
  right: 0;
  bottom: 100%;
  left: auto;
}

/* The two-factor pages (docs/adr/0053): the theme's own templates use these classes. */
.app-steps {
  display: grid;
  gap: calc(var(--spacing) * 4);
  margin-bottom: calc(var(--spacing) * 4);
  padding-inline-start: calc(var(--spacing) * 5);
  list-style: decimal;
}

#kc-totp-secret-qr-code {
  display: block;
  width: calc(var(--spacing) * 48);
  max-width: 100%;
  margin: calc(var(--spacing) * 3) auto;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}

.app-copy-row,
.app-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: calc(var(--spacing) * 2);
  margin-top: calc(var(--spacing) * 2);
}

.app-copy-row code,
.app-codes code {
  font-family: var(--font-mono);
  overflow-wrap: anywhere;
}

.app-copy-row code {
  flex: 1 1 calc(var(--spacing) * 40);
  padding: calc(var(--spacing) * 2);
  border-radius: var(--radius-md);
  background: var(--color-muted);
}

.app-status {
  min-height: var(--text-sm--line-height);
  margin-top: calc(var(--spacing) * 1);
  color: var(--color-muted-foreground);
  font-size: var(--text-sm);
}

.app-note {
  margin-top: calc(var(--spacing) * 2);
}

.app-field-error {
  color: var(--color-destructive);
}

.app-codes {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, calc(var(--spacing) * 40)), 1fr));
  gap: calc(var(--spacing) * 2) calc(var(--spacing) * 4);
  margin-top: calc(var(--spacing) * 4);
  padding: calc(var(--spacing) * 4);
  border-radius: var(--radius-md);
  background: var(--color-muted);
  list-style: none;
}

.app-choices {
  display: grid;
  gap: calc(var(--spacing) * 3);
  padding: 0;
  list-style: none;
}

.app-choice {
  display: grid;
  gap: calc(var(--spacing) * 1);
  width: 100%;
  padding: calc(var(--spacing) * 4);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-card);
  color: var(--color-foreground);
  text-align: start;
  cursor: pointer;
}

.app-choice:hover {
  background: var(--color-muted);
}

.app-choice-name {
  font-weight: var(--font-weight-semibold);
}

.app-choice-help {
  color: var(--color-muted-foreground);
  font-size: var(--text-sm);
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
