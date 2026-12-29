import { createHash } from 'node:crypto';
import { Checkbox } from '@workspace/ui';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RADIX_FORM_INPUT_STYLE } from '../src/server/csp.ts';

// The policy allows one style attribute by its hash (docs/adr/0041): the hidden input that Radix
// renders next to the checkbox in a form. When a Radix update changes that style, this fails
// before the browser would refuse it, and names the new hash.

describe('the style attribute the policy allows', () => {
  it('is exactly the one the checkbox renders in a form', () => {
    const html = renderToString(
      <form>
        <Checkbox aria-label="Fictional permission" />
      </form>,
    );
    const styles = [...html.matchAll(/style="([^"]*)"/g)].map((match) => match[1] ?? '');
    expect(styles).toHaveLength(1);
    const hashes = styles.map(
      (style) => `'sha256-${createHash('sha256').update(style).digest('base64')}'`,
    );
    expect(hashes).toEqual([RADIX_FORM_INPUT_STYLE]);
  });
});
