/**
 * The headers that let a mail client offer its own "unsubscribe": it posts to the URL, with one click
 * and no login (RFC 2369, RFC 8058). RFC 8058 wants the provider's DKIM signature to cover both.
 */
export function unsubscribeHeaders(url: string | undefined): Readonly<Record<string, string>> {
  if (url === undefined) return {};
  return {
    'List-Unsubscribe': `<${url}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
}
