// Locale helpers for next-intl without locale routing: pages are behind a login and per tenant, so
// their URLs carry the tenant, not the locale (docs/adr/0016). The locale comes from the browser's
// Accept-Language header.

/** The best supported locale for an Accept-Language header, or the default. */
export function negotiateLocale<L extends string>(
  acceptLanguage: string | null | undefined,
  supported: readonly L[],
  defaultLocale: L,
): L {
  if (acceptLanguage === null || acceptLanguage === undefined) return defaultLocale;
  const ranked = acceptLanguage
    .split(',')
    .slice(0, 20)
    .map((part, index) => {
      const [tag = '', ...params] = part.trim().split(';');
      const q = params
        .map((param) => /^\s*q=([01](?:\.\d{1,3})?)\s*$/.exec(param)?.[1])
        .find(Boolean);
      return { tag: tag.toLowerCase(), q: q === undefined ? 1 : Number(q), index };
    })
    .filter((entry) => entry.tag !== '' && entry.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index);
  for (const { tag } of ranked) {
    const exact = supported.find((locale) => locale.toLowerCase() === tag);
    if (exact !== undefined) return exact;
    const language = tag.split('-')[0];
    const base = supported.find((locale) => locale.toLowerCase().split('-')[0] === language);
    if (base !== undefined) return base;
  }
  return defaultLocale;
}

/** Message keys as dotted paths, such as `tenant.switcher.label`. */
export function messageKeys(messages: unknown, prefix = ''): string[] {
  if (typeof messages !== 'object' || messages === null) return [prefix];
  return Object.entries(messages).flatMap(([key, value]) =>
    messageKeys(value, prefix === '' ? key : `${prefix}.${key}`),
  );
}

/** Keys one locale has and the other lacks, both ways: empty when they match. */
export function keyDifferences(
  reference: unknown,
  other: unknown,
): { missing: string[]; extra: string[] } {
  const wanted = new Set(messageKeys(reference));
  const present = new Set(messageKeys(other));
  return {
    missing: [...wanted].filter((key) => !present.has(key)).sort(),
    extra: [...present].filter((key) => !wanted.has(key)).sort(),
  };
}
