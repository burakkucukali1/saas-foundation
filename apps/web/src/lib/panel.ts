// What a panel of the tenant page shows for the answer of its service: nothing for 'hidden' (the
// user may not see it, which is no failure), its failure state for 'failed', its data otherwise.

export type PanelAnswer<T extends object> = T | 'hidden' | 'failed';

export type PanelState<T extends object> =
  { readonly show: false } | { readonly show: true; readonly data: T | undefined };

export function panelState<T extends object>(answer: PanelAnswer<T>): PanelState<T> {
  if (answer === 'hidden') return { show: false };
  return { show: true, data: answer === 'failed' ? undefined : answer };
}
