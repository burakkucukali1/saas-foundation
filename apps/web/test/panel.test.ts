import { describe, expect, it } from 'vitest';
import { panelState } from '../src/lib/panel.ts';

describe('what a panel of the tenant page shows', () => {
  it('leaves the panel out for a user who may not see it', () => {
    expect(panelState<{ items: [] }>('hidden')).toEqual({ show: false });
  });

  it('shows its failure state when the service did not answer', () => {
    expect(panelState<{ items: [] }>('failed')).toEqual({ show: true, data: undefined });
  });

  it('shows the data the service answered with', () => {
    const data = { items: [] };
    expect(panelState(data)).toEqual({ show: true, data });
  });
});
