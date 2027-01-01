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
  .regex(/^[\w ,"-]+$/, 'a font list holds names, spaces, quotes, commas and hyphens only');
const textStyle = z.strictObject({ size: length, lineHeight: length });

// The colours are shadcn/ui's (docs/adr/0041): its components read them by these names, as CSS
// variables (`--primary`) and as Tailwind classes (`bg-primary`). `destructive-foreground` is the
// text on `destructive`, which shadcn/ui's current set leaves out. `success` and `warning` are this
// foundation's own (docs/adr/0049), for icons and text on the page's surfaces.
const colorSet = z.strictObject({
  background: color,
  foreground: color,
  card: color,
  'card-foreground': color,
  popover: color,
  'popover-foreground': color,
  primary: color,
  'primary-foreground': color,
  secondary: color,
  'secondary-foreground': color,
  muted: color,
  'muted-foreground': color,
  accent: color,
  'accent-foreground': color,
  destructive: color,
  'destructive-foreground': color,
  success: color,
  warning: color,
  border: color,
  input: color,
  ring: color,
});

export const tokensSchema = z.strictObject({
  /** The light colours: the default, on `:root`. */
  color: colorSet,
  /**
   * The dark colours (docs/adr/0043), the same keys: they apply under the `dark` class, which the
   * app sets on `<html>` for a viewer who chose dark or whose system is dark.
   */
  colorDark: colorSet,
  radius: z.strictObject({ sm: length, md: length, lg: length, xl: length }),
  /** Tailwind's spacing unit: `p-4` is four of it. */
  spacing: length,
  font: z.strictObject({ sans: fontList, mono: fontList }),
  fontWeight: z.strictObject({ normal: weight, medium: weight, semibold: weight }),
  text: z.strictObject({
    xs: textStyle,
    sm: textStyle,
    base: textStyle,
    lg: textStyle,
    xl: textStyle,
  }),
  container: z.strictObject({ sm: length, md: length, lg: length, xl: length }),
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
