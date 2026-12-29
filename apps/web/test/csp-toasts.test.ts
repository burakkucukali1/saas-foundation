import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { contentSecurityPolicy, EMPTY_STYLESHEET, SONNER_STYLESHEET } from '../src/server/csp.ts';

// Sonner adds its stylesheet to the page itself, without the request's nonce, so the policy allows
// that one text by its hash (docs/adr/0049). It adds the element empty and fills it then, and the
// browser checks both, so the empty text has its hash too. When a Sonner update changes the text, this fails
// before the browser would refuse it, and names the new hash.

describe('the stylesheet the policy allows by its hash', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is exactly the one Sonner adds', async () => {
    // The text of the element whenever a browser would check it: put into the page, then changed.
    const checked: string[] = [];
    const style = {
      text: '',
      appendChild: (text: string) => {
        style.text += text;
        checked.push(style.text);
      },
    };
    vi.stubGlobal('document', {
      head: { appendChild: (element: typeof style) => checked.push(element.text) },
      createElement: () => style,
      createTextNode: (text: string) => text,
    });
    await import('@workspace/ui/components/sonner');
    const hashes = checked.map(
      (text) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`,
    );
    expect(hashes).toEqual([EMPTY_STYLESHEET, SONNER_STYLESHEET]);
  });

  it('is allowed as a style element only', () => {
    const policy = contentSecurityPolicy({
      nonce: 'fictional-nonce',
      identityProvider: new URL('http://localhost:15080/realms/example-product'),
      development: false,
    }).split('; ');
    const holding = policy.filter((directive) => directive.includes(SONNER_STYLESHEET));
    expect(holding).toEqual([
      `style-src 'self' 'nonce-fictional-nonce' ${SONNER_STYLESHEET} ${EMPTY_STYLESHEET}`,
    ]);
  });
});
