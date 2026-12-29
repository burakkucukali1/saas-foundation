import { readTokens } from '@workspace/design-tokens';
import { renderEmailLayout, type EmailBrand } from '@workspace/email-layout';
import type { EmailContent } from '../../src/domain/email.ts';

/** The brand of the tests' emails (fictional). */
export const TEST_BRAND: EmailBrand = { productName: 'Example Product', tokens: readTokens() };

/** An email's plain text, as a reader gets it. */
export function textOf(content: EmailContent): string {
  return renderEmailLayout(content, TEST_BRAND).text;
}
