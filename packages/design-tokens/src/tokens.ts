import { readFileSync } from 'node:fs';
import { z } from 'zod';

// The theme file's shape. Every key is fixed, so a product's theme changes values only, and the
// types below follow the schema. Values are restricted to plain colors, lengths, weights and font
// lists, so a theme file cannot inject other CSS.

const color = z.string().regex(/^#[0-9a-f]{6}$/, 'a color is #rrggbb in lowercase');
const length = z.string().regex(/^\d+(\.\d+)?rem$/, 'a length is in rem, such as 0.5rem');
const weight = z.string().regex(/^[1-9]00$/, 'a font weight is 100 to 900');
const fontList = z
  .string()
  .min(1)
  .regex(/^[\w\s,"-]+$/, 'a font list holds names, quotes, commas and hyphens only');
const textStyle = z.strictObject({ size: length, lineHeight: length });

export const tokensSchema = z.strictObject({
  color: z.strictObject({
    background: color,
    foreground: color,
    muted: color,
    'muted-foreground': color,
    surface: color,
    'surface-foreground': color,
    border: color,
    input: color,
    ring: color,
    primary: color,
    'primary-foreground': color,
    danger: color,
    'danger-foreground': color,
  }),
  radius: z.strictObject({ sm: length, md: length, lg: length }),
  /** Tailwind's spacing unit: `p-4` is four of it. */
  spacing: length,
  font: z.strictObject({ sans: fontList, mono: fontList }),
  fontWeight: z.strictObject({ normal: weight, medium: weight, semibold: weight }),
  text: z.strictObject({ sm: textStyle, base: textStyle, lg: textStyle, xl: textStyle }),
  container: z.strictObject({ sm: length, md: length, lg: length }),
  breakpoint: z.strictObject({ sm: length, md: length }),
});

export type Tokens = z.infer<typeof tokensSchema>;
export type ColorToken = keyof Tokens['color'];
export type RadiusToken = keyof Tokens['radius'];
export type TextToken = keyof Tokens['text'];

/** The default theme file of this package. */
export const DEFAULT_TOKENS_FILE: string = new URL('../tokens.json', import.meta.url).pathname
  // file URLs on Windows start with /C:/.
  .replace(/^\/([A-Za-z]:)/, '$1');

/** Parses a theme; throws naming every wrong key. */
export function parseTokens(value: unknown): Tokens {
  const result = tokensSchema.safeParse(value);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`,
    );
    throw new Error(`Invalid theme file:\n  ${problems.join('\n  ')}`);
  }
  return result.data;
}

/** Reads and parses a theme file. */
export function readTokens(file: string = DEFAULT_TOKENS_FILE): Tokens {
  return parseTokens(JSON.parse(readFileSync(file, 'utf8')));
}
