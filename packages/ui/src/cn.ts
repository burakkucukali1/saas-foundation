/** Joins class names, skipping empty ones. Later classes do not override earlier ones: avoid clashes. */
export function cn(...classes: readonly (string | false | null | undefined)[]): string {
  return classes
    .filter((value): value is string => typeof value === 'string' && value !== '')
    .join(' ');
}
