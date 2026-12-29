import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { afterAll, describe, it } from 'vitest';
import { noLiteralStyles } from '../theme-rule.js';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

tester.run('theme/no-literal-styles', noLiteralStyles, {
  valid: [
    { code: `const c = 'bg-primary text-primary-foreground rounded-md px-4 py-2 text-sm';` },
    { code: `const c = 'border border-border focus-visible:ring-2 ring-ring max-w-md';` },
    { code: 'const c = `p-${size} text-destructive`;' },
    { code: `const label = 'Saved 3 roles';` },
    { code: `const el = <div className="bg-card text-card-foreground" />;` },
    { code: `const href = '/t/north#roles';` },
    // Arbitrary variants choose the element; the utility after them is a token class.
    { code: `const c = 'has-[>svg]:px-3 [&_svg]:size-4 data-[state=checked]:bg-primary';` },
    { code: `const c = "[&_svg:not([class*='size-'])]:size-4 [a&]:hover:bg-accent";` },
    { code: `const c = 'aria-invalid:border-destructive group-data-[disabled=true]:opacity-50';` },
    // The forms shadcn/ui's components use.
    { code: `const c = '*:data-[slot=alert-description]:text-destructive';` },
    { code: `const c = '[.border-b]:pb-6 [.border-t]:pt-6 @container/card-header';` },
    { code: `const c = 'has-[select:disabled]:opacity-50 md:w-56 max-md:hidden';` },
    { code: `const c = 'data-[slot=min-x]:p-2 group-has-data-[size=sm]:h-8';` },
  ],
  invalid: [
    { code: `const c = 'bg-[#ff0000]';`, errors: [{ messageId: 'color' }] },
    { code: `const c = '#1d4ed8';`, errors: [{ messageId: 'color' }] },
    { code: `const c = 'color: rgb(0 0 0)';`, errors: [{ messageId: 'color' }] },
    { code: `const c = 'oklch(0.6 0.2 250)';`, errors: [{ messageId: 'color' }] },
    { code: `const c = 'width: 12px';`, errors: [{ messageId: 'length' }] },
    { code: 'const c = `gap 1.5rem`;', errors: [{ messageId: 'length' }] },
    { code: `const c = 'w-[13ch] p-2';`, errors: [{ messageId: 'length' }] },
    { code: `const c = 'p-2 w-[var(--x)]';`, errors: [{ messageId: 'arbitrary' }] },
    { code: `const c = 'hover:[mask-type:alpha]';`, errors: [{ messageId: 'arbitrary' }] },
    { code: `const c = '[&_svg]:w-[var(--x)]';`, errors: [{ messageId: 'arbitrary' }] },
    { code: `const c = 'has-[>svg]:grid-cols-[auto_1fr]';`, errors: [{ messageId: 'arbitrary' }] },
    {
      code: `const c = 'max-h-(--radix-select-content-available-height)';`,
      errors: [{ messageId: 'arbitrary' }],
    },
    { code: `const c = 'focus-visible:ring-[3px]';`, errors: [{ messageId: 'length' }] },
    { code: `const c = 'max-[600px]:hidden';`, errors: [{ messageId: 'length' }] },
    // Variants that carry a value: breakpoints and feature queries are not selectors.
    { code: `const c = 'max-[var(--bp)]:hidden';`, errors: [{ messageId: 'arbitrary' }] },
    { code: `const c = 'min-[calc(100%-1rem)]:hidden';`, errors: [{ messageId: 'arbitrary' }] },
    { code: `const c = 'supports-[display:grid]:grid';`, errors: [{ messageId: 'arbitrary' }] },
    { code: `const c = '@min-(--card):p-2';`, errors: [{ messageId: 'arbitrary' }] },
    { code: `const c = 'md:not-supports-[gap:1]:p-2';`, errors: [{ messageId: 'arbitrary' }] },
    { code: `const c = 'bg-blue-500';`, errors: [{ messageId: 'palette' }] },
    { code: `const c = 'hover:text-white';`, errors: [{ messageId: 'palette' }] },
    { code: `const el = <div style={{ margin: 0 }} />;`, errors: [{ messageId: 'style' }] },
    { code: `const el = <div className="bg-blue-500" />;`, errors: [{ messageId: 'palette' }] },
    { code: `const el = <div className="p-[3px]" />;`, errors: [{ messageId: 'length' }] },
    { code: `const el = <div className={'text-[#123456]'} />;`, errors: [{ messageId: 'color' }] },
    {
      code: 'const el = <div className={`gap-2 ${open ? "w-[var(--w)]" : ""}`} />;',
      errors: [{ messageId: 'arbitrary' }],
    },
  ],
});
