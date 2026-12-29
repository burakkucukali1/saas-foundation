// ESLint rule `theme/no-literal-styles`: component code takes every visual value from the theme
// file (packages/design-tokens), through Tailwind classes made from its tokens. It reports, in
// any string or template literal:
//   - literal colors: #rgb, #rrggbb, rgb(), hsl(), oklch() and the other color functions;
//   - literal lengths: 12px, 1.5rem, 2em, 50vh;
//   - Tailwind arbitrary values and properties: w-[13px], bg-[var(--x)], w-(--x),
//     [mask-type:alpha];
//   - Tailwind's default palette: bg-blue-500, text-white (they are not tokens);
// and every JSX `style` attribute.
//
// Arbitrary variants are allowed (docs/adr/0041): `has-[>svg]:`, `[&_svg]:`,
// `data-[state=open]:` choose which element a class applies to, and carry no value. shadcn/ui's
// components use them. Only the class's utility, after its last variant, must be a token class.
// Variants that carry a value (`max-[40rem]:`, `supports-[display:grid]:`) are refused.

/**
 * The first class in `text` whose utility (after its variants) is an arbitrary value or
 * property, or undefined. Brackets and parentheses nest: `[&_svg:not([class*='size-'])]:size-4`
 * has the one variant `[&_svg:not([class*='size-'])]` and the utility `size-4`.
 */
export function arbitraryUtility(text) {
  for (const candidate of text.split(/\s+/)) {
    let depth = 0;
    let segmentStart = 0;
    const variants = [];
    for (let index = 0; index < candidate.length; index += 1) {
      const character = candidate[index];
      if (character === '[' || character === '(') depth += 1;
      else if (character === ']' || character === ')') depth = Math.max(0, depth - 1);
      else if (character === ':' && depth === 0) {
        variants.push(candidate.slice(segmentStart, index));
        segmentStart = index + 1;
      }
    }
    const utility = candidate.slice(segmentStart);
    if (/[[(]/.test(utility)) return candidate;
    if (variants.some(carriesValue)) return candidate;
  }
  return undefined;
}

/**
 * Whether a variant carries a value: an arbitrary breakpoint (`max-[40rem]:`, `@min-[20rem]:`) or
 * feature query (`supports-[display:grid]:`). Breakpoints are tokens; selector variants are not
 * values.
 */
function carriesValue(variant) {
  const bracket = variant.search(/[[(]/);
  if (bracket === -1) return false;
  return /(?:^|[-@])(?:min|max|supports)-$/.test(variant.slice(0, bracket));
}

const CHECKS = [
  { id: 'color', pattern: /#[0-9a-fA-F]{3,8}\b/ },
  { id: 'color', pattern: /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/ },
  { id: 'length', pattern: /(?:^|[^\w-])\d+(?:\.\d+)?(?:px|rem|em|vh|vw|vmin|vmax|pt|ch)\b/ },
  { id: 'arbitrary', find: arbitraryUtility },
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
      for (const check of CHECKS) {
        const found = check.find === undefined ? check.pattern.exec(text)?.[0] : check.find(text);
        if (found !== undefined) {
          context.report({ node, messageId: check.id, data: { text: found.trim() } });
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
