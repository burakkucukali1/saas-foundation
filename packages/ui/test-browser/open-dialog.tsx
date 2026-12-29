import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
} from '../src/index.ts';
import { faded, times } from './gallery.tsx';
import type { LivePart } from './live.ts';

// The page of the dialog test: a question over the page, held open, as the app asks before an action
// that ends or deletes something (docs/adr/0050).

export const DIALOG_PARTS: readonly LivePart[] = [
  {
    components: ['AlertDialog', 'AlertDialogTrigger', 'AlertDialogContent'],
    selector: '[data-slot="alert-dialog-content"]',
    expect: [
      { property: 'background-color', value: (t) => t.color.card },
      { property: 'color', value: (t) => t.color['card-foreground'] },
      { property: 'border-top-color', value: (t) => t.color.border },
      { property: 'border-top-left-radius', value: (t) => t.radius.lg },
      { property: 'padding-left', value: (t) => times(t.spacing, 6) },
    ],
  },
  {
    components: ['AlertDialogContent'],
    selector: '[data-slot="alert-dialog-overlay"]',
    expect: [{ property: 'background-color', value: (t) => faded(t.color.background, 80) }],
  },
  {
    components: ['AlertDialogHeader', 'AlertDialogTitle'],
    selector: '[data-slot="alert-dialog-title"]',
    expect: [
      { property: 'font-size', value: (t) => t.text.lg.size },
      { property: 'font-weight', value: (t) => t.fontWeight.semibold },
    ],
  },
  {
    components: ['AlertDialogDescription'],
    selector: '[data-slot="alert-dialog-description"]',
    expect: [
      { property: 'color', value: (t) => t.color['muted-foreground'] },
      { property: 'font-size', value: (t) => t.text.sm.size },
    ],
  },
  {
    components: ['AlertDialogFooter', 'AlertDialogAction'],
    selector: '[data-slot="alert-dialog-footer"] [data-variant="destructive"]',
    expect: [
      { property: 'color', value: (t) => t.color['destructive-foreground'] },
      { property: 'height', value: (t) => times(t.spacing, 9) },
    ],
  },
  {
    components: ['AlertDialogCancel'],
    selector: '[data-slot="alert-dialog-footer"] [data-variant="outline"]',
    expect: [{ property: 'border-top-left-radius', value: (t) => t.radius.md }],
  },
];

export function OpenDialog(): ReactNode {
  return (
    <main className="bg-background p-6 font-sans text-foreground">
      <h1>Settings</h1>
      <AlertDialog defaultOpen>
        <AlertDialogTrigger asChild>
          <Button variant="destructive">End subscription</Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>End the subscription?</AlertDialogTitle>
            <AlertDialogDescription>
              North keeps its plan until the period ends.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction variant="destructive">End it</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}

const root = typeof document === 'undefined' ? null : document.getElementById('root');
if (root !== null) createRoot(root).render(<OpenDialog />);
