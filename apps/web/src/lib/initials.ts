/** The first letter, whole: also one outside Unicode's basic plane, which is two units long. */
function firstLetter(word: string): string {
  const code = word.codePointAt(0);
  return code === undefined ? '' : String.fromCodePoint(code);
}

/**
 * The one or two letters an avatar shows for a name (docs/adr/0051): the first of its first and last
 * words. Words without a letter or digit at their start, such as "(e2e)" or "&", do not count.
 */
export function initialsOf(name: string): string {
  const words = name.split(/\s+/u).filter((word) => /^[\p{L}\p{N}]/u.test(word));
  const picked = words.length > 1 ? [words[0] ?? '', words.at(-1) ?? ''] : words;
  const letters = picked.map(firstLetter).join('');
  return letters === '' ? '?' : letters.toUpperCase();
}
