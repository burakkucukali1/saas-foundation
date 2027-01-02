// The one layout of every email (docs/adr/0048): the notification service's own emails, and the
// ones Keycloak sends itself (src/keycloak.ts makes its email theme from this same function).
// Tables and inline styles, because mail clients support little else; the colours come from the
// theme file. No images and nothing loaded from elsewhere: nothing to block, nothing that tracks.
import type { Tokens } from '@workspace/design-tokens';

/** What an email says, without its look. Every value is plain text. */
export interface EmailDocument {
  /** A BCP 47 language tag, for screen readers and hyphenation. */
  readonly locale: string;
  readonly subject: string;
  readonly heading: string;
  readonly paragraphs: readonly string[];
  /** One button. `hint` introduces the same link in full, for clients that show no button. */
  readonly action?:
    { readonly label: string; readonly url: string; readonly hint: string } | undefined;
  /** Said after the button, such as when to ignore the email. */
  readonly closing?: readonly string[] | undefined;
  /** Why the reader gets this email. */
  readonly footer: string;
  /** A link after the footer, such as to get no more of these emails. */
  readonly footerLink?: { readonly label: string; readonly url: string } | undefined;
}

export interface EmailBrand {
  readonly productName: string;
  readonly tokens: Tokens;
}

export interface RenderedEmail {
  readonly html: string;
  readonly text: string;
}

const ENTITIES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Text as HTML content or an attribute in double quotes: no value becomes markup. */
function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ENTITIES[character] ?? '');
}

/** Mail clients know px better than rem: the theme's lengths at a root size of 16px. */
function px(rem: string): string {
  return `${String(Math.round(Number.parseFloat(rem) * 16))}px`;
}

/** The dark colours, for clients that support the query; others keep the light ones. */
function darkStyles({ colorDark }: Tokens): string {
  return [
    '@media (prefers-color-scheme: dark) {',
    `  .email-page { background: ${colorDark.background} !important; }`,
    `  .email-card { background: ${colorDark.card} !important; border-color: ${colorDark.border} !important; }`,
    `  .email-text { color: ${colorDark.foreground} !important; }`,
    `  .email-muted { color: ${colorDark['muted-foreground']} !important; }`,
    `  .email-link { color: ${colorDark.primary} !important; }`,
    `  .email-button { background: ${colorDark.primary} !important; color: ${colorDark['primary-foreground']} !important; }`,
    '}',
  ].join('\n');
}

function renderText(document: EmailDocument, brand: EmailBrand): string {
  const { action, footerLink } = document;
  return `${[
    ...document.paragraphs,
    ...(action === undefined ? [] : [`${action.label}: ${action.url}`]),
    ...(document.closing ?? []),
    `--\n${brand.productName}\n${document.footer}`,
    ...(footerLink === undefined ? [] : [`${footerLink.label}: ${footerLink.url}`]),
  ].join('\n\n')}\n`;
}

function renderHtml(document: EmailDocument, { productName, tokens }: EmailBrand): string {
  const { color, font, fontWeight, radius, text } = tokens;
  const family = escapeHtml(font.sans);
  const body = `margin: 0 0 16px; font-size: ${px(text.base.size)}; line-height: ${px(text.base.lineHeight)}; color: ${color.foreground};`;
  const small = `font-size: ${px(text.xs.size)}; line-height: ${px(text.xs.lineHeight)}; color: ${color['muted-foreground']};`;
  const paragraph = (value: string): string =>
    `                <p class="email-text" style="${body}">${escapeHtml(value)}</p>`;
  const { action, footerLink } = document;
  const footerLinkHtml =
    footerLink === undefined
      ? ''
      : `<br><a class="email-link" href="${escapeHtml(footerLink.url)}" style="color: ${color.primary};">${escapeHtml(footerLink.label)}</a>`;
  return [
    '<!doctype html>',
    `<html lang="${escapeHtml(document.locale)}">`,
    '  <head>',
    '    <meta charset="utf-8">',
    '    <meta name="viewport" content="width=device-width, initial-scale=1">',
    '    <meta name="color-scheme" content="light dark">',
    '    <meta name="supported-color-schemes" content="light dark">',
    `    <title>${escapeHtml(document.subject)}</title>`,
    '    <style>',
    darkStyles(tokens),
    '    </style>',
    '  </head>',
    `  <body class="email-page" style="margin: 0; padding: 0; background: ${color.muted}; font-family: ${family};">`,
    `    <table role="presentation" class="email-page" width="100%" cellpadding="0" cellspacing="0" style="background: ${color.muted};">`,
    '      <tr>',
    '        <td align="center" style="padding: 32px 16px;">',
    '          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width: 560px; text-align: left;">',
    '            <tr>',
    `              <td class="email-text" style="padding: 0 8px 16px; font-size: ${px(text.lg.size)}; line-height: ${px(text.lg.lineHeight)}; font-weight: ${fontWeight.semibold}; color: ${color.foreground};">${escapeHtml(productName)}</td>`,
    '            </tr>',
    '            <tr>',
    `              <td class="email-card" style="padding: 32px 24px 16px; background: ${color.card}; border: 1px solid ${color.border}; border-radius: ${px(radius.xl)};">`,
    `                <h1 class="email-text" style="margin: 0 0 16px; font-size: ${px(text.xl.size)}; line-height: ${px(text.xl.lineHeight)}; font-weight: ${fontWeight.semibold}; color: ${color.foreground};">${escapeHtml(document.heading)}</h1>`,
    ...document.paragraphs.map(paragraph),
    ...(action === undefined
      ? []
      : [
          '                <p style="margin: 24px 0;">',
          `                  <a class="email-button" href="${escapeHtml(action.url)}" style="display: inline-block; padding: 12px 24px; background: ${color.primary}; color: ${color['primary-foreground']}; border-radius: ${px(radius.md)}; font-size: ${px(text.base.size)}; font-weight: ${fontWeight.medium}; text-decoration: none;">${escapeHtml(action.label)}</a>`,
          '                </p>',
          `                <p class="email-muted" style="margin: 0 0 16px; ${small}">${escapeHtml(action.hint)}<br><a class="email-link" href="${escapeHtml(action.url)}" style="color: ${color.primary}; word-break: break-all;">${escapeHtml(action.url)}</a></p>`,
        ]),
    ...(document.closing ?? []).map(paragraph),
    '              </td>',
    '            </tr>',
    '            <tr>',
    `              <td class="email-muted" style="padding: 16px 8px 0; ${small}">${escapeHtml(document.footer)}${footerLinkHtml}</td>`,
    '            </tr>',
    '          </table>',
    '        </td>',
    '      </tr>',
    '    </table>',
    '  </body>',
    '</html>',
    '',
  ].join('\n');
}

/** The same content as HTML and as plain text. */
export function renderEmailLayout(document: EmailDocument, brand: EmailBrand): RenderedEmail {
  return { html: renderHtml(document, brand), text: renderText(document, brand) };
}
