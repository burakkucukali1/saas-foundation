import type { Expectation } from './gallery.tsx';

// Pages of parts that render only in the browser (docs/adr/0047, 0049): a menu held open, toasts on
// screen. Each is one file of this folder that renders itself into #root; the test bundles it,
// runs it in the page and checks its parts.

/** A part of a live page, and the styles it must take from the theme file. */
export interface LivePart {
  /** The component names this part covers, as index.ts exports them. */
  readonly components: readonly string[];
  /** The test checks the first element of the page that matches. */
  readonly selector: string;
  /** Whether the test focuses it first, for the styles of a highlighted item. */
  readonly focus?: boolean;
  readonly expect: readonly Expectation[];
}
