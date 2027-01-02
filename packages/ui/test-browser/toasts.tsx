import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Button, Toaster, toast } from '../src/index.ts';
import type { LivePart } from './live.ts';

// The page of the toast test: one toast of each kind the app shows, side by side and never closed,
// and a button for one more than Sonner shows at once.

export const TOAST_PARTS: readonly LivePart[] = [
  {
    components: ['Toaster'],
    selector: '[data-sonner-toast]',
    expect: [
      { property: 'background-color', value: (t) => t.color.popover },
      { property: 'color', value: (t) => t.color['popover-foreground'] },
      { property: 'border-top-color', value: (t) => t.color.border },
      { property: 'border-top-left-radius', value: (t) => t.radius.lg },
      { property: 'font-size', value: (t) => t.text.sm.size },
      { property: 'font-family', value: (t) => t.font.sans },
      { property: 'padding-left', value: (t) => `${String(Number.parseFloat(t.spacing) * 4)}rem` },
    ],
  },
  {
    components: ['Toaster'],
    selector: '[data-sonner-toast] [data-title]',
    expect: [{ property: 'font-weight', value: (t) => t.fontWeight.medium }],
  },
  {
    components: ['Toaster'],
    selector: '[data-sonner-toast] [data-close-button]',
    expect: [
      { property: 'color', value: (t) => t.color['muted-foreground'] },
      { property: 'border-top-left-radius', value: (t) => t.radius.sm },
    ],
  },
  ...(['success', 'warning', 'destructive'] as const).map((color): LivePart => ({
    components: ['Toaster'],
    selector: `[data-type="${color === 'destructive' ? 'error' : color}"] [data-icon] svg`,
    expect: [{ property: 'color', value: (t) => t.color[color] }],
  })),
];

const stay = { duration: Number.POSITIVE_INFINITY };

export function Toasts(): ReactNode {
  return (
    <main className="bg-background p-6 font-sans text-foreground">
      <h1>Toasts</h1>
      <Button onClick={() => toast.success('The workspace was renamed.', stay)}>
        Show another
      </Button>
      <Toaster expand labels={{ region: 'Messages', close: 'Close message' }} />
    </main>
  );
}

const root = typeof document === 'undefined' ? null : document.getElementById('root');
if (root !== null) {
  createRoot(root).render(<Toasts />);
  toast.success('Invitation sent.', stay);
  toast.warning('The plan allows no more members.', stay);
  toast.error('The role could not be saved.', stay);
}
