// The Keycloak email theme's templates, made from the shared layout (docs/adr/0048): Keycloak sends
// the emails that carry its own action links (a password reset), because it hands such a link to no
// one. The layout is rendered with markers in place of the texts, and each marker then becomes the
// FreeMarker expression that fills it. The texts are in the theme's messages files.
import type { Tokens } from '@workspace/design-tokens';
import { renderEmailLayout, type EmailDocument } from './layout.ts';

/** Marker → FreeMarker expression. Keycloak's HTML templates escape every `${…}` themselves. */
const EXPRESSIONS: Readonly<Record<string, string>> = {
  MARKLOCALE: '${locale.language}',
  MARKSUBJECT: '${msg("passwordResetSubject")}',
  MARKPRODUCT: '${msg("productName")}',
  MARKHEADING: '${msg("passwordResetHeading")}',
  MARKINTRO: '${msg("passwordResetIntro")}',
  MARKEXPIRY: '${msg("passwordResetExpiry", linkExpirationFormatter(linkExpiration))}',
  MARKACTION: '${msg("passwordResetAction")}',
  MARKLINK: '${link}',
  MARKHINT: '${msg("emailLinkHint")}',
  MARKCLOSING: '${msg("passwordResetIgnore")}',
  MARKFOOTER: '${msg("passwordResetFooter")}',
};

const DOCUMENT: EmailDocument = {
  locale: 'MARKLOCALE',
  subject: 'MARKSUBJECT',
  heading: 'MARKHEADING',
  paragraphs: ['MARKINTRO', 'MARKEXPIRY'],
  action: { label: 'MARKACTION', url: 'MARKLINK', hint: 'MARKHINT' },
  closing: ['MARKCLOSING'],
  footer: 'MARKFOOTER',
};

function fill(template: string): string {
  return template.replace(/MARK[A-Z]+/g, (marker) => {
    const expression = EXPRESSIONS[marker];
    if (expression === undefined) throw new Error(`No expression for ${marker}`);
    return expression;
  });
}

/**
 * The templates by their path in the email theme. `executeActions` is the email of the actions a
 * service asks for; this foundation asks only for a new password, so it says the same as
 * `password-reset` (Keycloak's "Forgot password?").
 */
export function keycloakEmailTemplates(tokens: Tokens): Readonly<Record<string, string>> {
  const { html, text } = renderEmailLayout(DOCUMENT, { productName: 'MARKPRODUCT', tokens });
  const note =
    '<#-- Generated from the email layout by @workspace/email-layout (pnpm keycloak:theme). Do not edit. -->';
  const htmlTemplate = `${note}\n${fill(html)}`;
  const textTemplate = `<#ftl output_format="plainText">\n${note}\n${fill(text)}`;
  return {
    'html/executeActions.ftl': htmlTemplate,
    'html/password-reset.ftl': htmlTemplate,
    'text/executeActions.ftl': textTemplate,
    'text/password-reset.ftl': textTemplate,
  };
}
