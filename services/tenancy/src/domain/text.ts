/**
 * Text a user chose, as others may be shown it: without control characters and invisible format
 * characters (bidirectional overrides, zero-width spaces), which could disguise it, and at most
 * `max` UTF-16 units long, never cut inside a character. Empty when nothing visible is left.
 */
export function plainText(value: string, max: number): string {
  const cleaned = value
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\p{Cf}/gu, '')
    .trim();
  let short = '';
  for (const character of cleaned) {
    if (short.length + character.length > max) break;
    short += character;
  }
  return short.trim();
}
