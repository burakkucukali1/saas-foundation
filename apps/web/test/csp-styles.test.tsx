import { createHash } from 'node:crypto';
import { Checkbox, Tabs, TabsContent, TabsList, TabsTrigger } from '@workspace/ui';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RADIX_FORM_INPUT_STYLE, RADIX_TABS_STYLES } from '../src/server/csp.ts';

// The policy allows a few style attributes by their hashes: the hidden input that Radix renders next to
// the checkbox in a form (docs/adr/0041), and those of its tabs (docs/adr/0060). When a Radix update
// changes one, this fails before the browser would refuse it, and names the new hash.

function styleHashes(element: ReactNode): string[] {
  const styles = [...renderToString(element).matchAll(/style="([^"]*)"/g)];
  return styles.map(
    (match) =>
      `'sha256-${createHash('sha256')
        .update(match[1] ?? '')
        .digest('base64')}'`,
  );
}

describe('the style attributes the policy allows', () => {
  it('are exactly the one the checkbox renders in a form', () => {
    const form = (
      <form>
        <Checkbox aria-label="Fictional permission" />
      </form>
    );
    expect(styleHashes(form)).toEqual([RADIX_FORM_INPUT_STYLE]);
  });

  it('and the two the tabs render', () => {
    const tabs = (
      <Tabs defaultValue="one">
        <TabsList aria-label="Parts">
          <TabsTrigger value="one">One</TabsTrigger>
          <TabsTrigger value="two">Two</TabsTrigger>
        </TabsList>
        <TabsContent value="one">The first part</TabsContent>
        <TabsContent value="two">The second part</TabsContent>
      </Tabs>
    );
    expect([...new Set(styleHashes(tabs))].sort()).toEqual([...RADIX_TABS_STYLES].sort());
  });
});
