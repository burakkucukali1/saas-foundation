// ESLint rule `theme/no-literal-styles`: component code takes every visual value from the theme
// file (packages/design-tokens), through Tailwind classes made from its tokens. It reports, in
// any string or template literal:
//   - literal colors: #rgb, #rrggbb, rgb(), hsl(), oklch() and the other color functions;
//   - literal lengths: 12px, 1.5rem, 2em, 50vh;
//   - Tailwind arbitrary values and properties: w-[13px], bg-[var(--x)], [mask-type:alpha];
//   - Tailwind's default palette: bg-blue-500, text-white (they are not tokens);
// and every JSX `style` attribute.

const CHECKS = [
  { id: 'color', pattern: /#[0-9a-fA-F]{3,8}\b/ },
  { id: 'color', pattern: /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/ },
  { id: 'length', pattern: /(?:^|[^\w-])\d+(?:\.\d+)?(?:px|rem|em|vh|vw|vmin|vmax|pt|ch)\b/ },
  { id: 'arbitrary', pattern: /(?:^|\s)[\w:/.!-]*\[[^\]\s]+\]/ },
  {
    id: 'palette',
    pattern:
      /(?:^|[\s:])(?:bg|text|border|ring|fill|stroke|outline|decoration|accent|caret|from|via|to|shadow|divide|placeholder)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|black|white)\b/,
  },
];

/** @type {import('eslint').Rule.RuleModule} */
export const noLiteralStyles = {
  meta: {
    type: 'problem',
    docs: { description: 'Component styles come from theme tokens only.' },
    schema: [],
    messages: {
      color: 'Literal color "{{text}}": use a color token class (bg-primary, text-foreground).',
      length: 'Literal length "{{text}}": use a spacing, radius, text or container token.',
      arbitrary: 'Tailwind arbitrary value "{{text}}": add a token to the theme file instead.',
      palette: 'Tailwind palette color "{{text}}": only theme tokens exist.',
      style: 'Inline style: use token classes, so the theme file stays the only source of values.',
    },
  },
  create(context) {
    /** @param {import('estree').Node} node @param {string} text */
    function check(node, text) {
      for (const { id, pattern } of CHECKS) {
        const match = pattern.exec(text);
        if (match !== null) {
          context.report({ node, messageId: id, data: { text: match[0].trim() } });
          return;
        }
      }
    }
    return {
      Literal(node) {
        if (typeof node.value === 'string') check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? node.value.raw);
      },
      JSXAttribute(node) {
        if (node.name.type === 'JSXIdentifier' && node.name.name === 'style') {
          context.report({ node, messageId: 'style' });
        }
      },
    };
  },
};

export const themePlugin = { rules: { 'no-literal-styles': noLiteralStyles } };
