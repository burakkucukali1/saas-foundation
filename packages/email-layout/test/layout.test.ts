import { parseTokens, readTokens } from '@workspace/design-tokens';
import { describe, expect, it } from 'vitest';
import { renderEmailLayout, type EmailDocument } from '../src/index.ts';

const tokens = readTokens();
const brand = { productName: 'Example Product', tokens };
const full: EmailDocument = {
  locale: 'de',
  subject: 'A subject',
  heading: 'A heading',
  paragraphs: ['First.', 'Second.'],
  action: { label: 'Open', url: 'https://app.example.test/x?a=1&b=2', hint: 'Or this link:' },
  closing: ['Ignore it otherwise.'],
  footer: 'Why you get this.',
  footerLink: { label: 'Stop them', url: 'https://app.example.test/stop?a=1&b=2' },
};

describe('the email layout', () => {
  it('puts the product, heading, texts, button and footer into the HTML, in order', () => {
    const { html } = renderEmailLayout(full, brand);
    const order = [
      '>Example Product<',
      '>A heading<',
      '>First.<',
      '>Second.<',
      '>Open</a>',
      '>Or this link:<',
      '>Ignore it otherwise.<',
      '>Why you get this.<',
      '>Stop them</a>',
    ].map((part) => html.indexOf(part));
    expect(order.every((index) => index > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html).toContain('<html lang="de">');
    expect(html).toContain('href="https://app.example.test/x?a=1&amp;b=2"');
    expect(html).toContain('href="https://app.example.test/stop?a=1&amp;b=2"');
  });

  it('fits a phone: a viewport, and a card that only has a maximum width', () => {
    const { html } = renderEmailLayout(full, brand);
    expect(html).toContain('content="width=device-width, initial-scale=1"');
    expect(html).toContain('max-width: 560px');
    expect(html).not.toMatch(/[^-]width: \d+px/);
  });

  it('writes the same as plain text, with the full link', () => {
    expect(renderEmailLayout(full, brand).text).toBe(
      [
        'First.',
        'Second.',
        'Open: https://app.example.test/x?a=1&b=2',
        'Ignore it otherwise.',
        '--\nExample Product\nWhy you get this.',
        'Stop them: https://app.example.test/stop?a=1&b=2\n',
      ].join('\n\n'),
    );
  });

  it('leaves every link out when there is none', () => {
    const { html } = renderEmailLayout(
      { locale: 'en', subject: 'S', heading: 'H', paragraphs: ['P'], footer: 'F' },
      brand,
    );
    expect(html).not.toContain('<a ');
  });

  it('turns no value into markup', () => {
    const evil = `"><img src=x onerror='alert(1)'>&`;
    const { html } = renderEmailLayout(
      {
        locale: evil,
        subject: evil,
        heading: evil,
        paragraphs: [evil],
        action: { label: evil, url: evil, hint: evil },
        closing: [evil],
        footer: evil,
        footerLink: { label: evil, url: evil },
      },
      { productName: evil, tokens },
    );
    expect(html).not.toContain('<img');
    expect(html).not.toContain("onerror='");
  });

  it("uses the theme file's colours, light and dark, and follows a change to it", () => {
    const { html } = renderEmailLayout(full, brand);
    expect(html).toContain(`background: ${tokens.color.primary}`);
    expect(html).toContain(`background: ${tokens.colorDark.primary} !important`);
    const changed = parseTokens({ ...tokens, color: { ...tokens.color, primary: '#0f766e' } });
    expect(renderEmailLayout(full, { ...brand, tokens: changed }).html).toContain('#0f766e');
  });

  it('loads nothing from anywhere: no image, stylesheet or script', () => {
    const { html } = renderEmailLayout(full, brand);
    expect(html).not.toMatch(/<(img|link|script|iframe)|url\(/);
  });
});
