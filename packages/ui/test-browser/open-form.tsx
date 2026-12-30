import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Input,
  Label,
} from '../src/index.ts';
import { faded, times } from './gallery.tsx';
import type { LivePart } from './live.ts';

// The page of the form dialog test: a form over the page, held open, as the app asks for a new
// member's address (docs/adr/0052).

export const FORM_PARTS: readonly LivePart[] = [
  {
    components: ['Dialog', 'DialogTrigger', 'DialogContent'],
    selector: '[data-slot="dialog-content"]',
    expect: [
      { property: 'background-color', value: (t) => t.color.card },
      { property: 'color', value: (t) => t.color['card-foreground'] },
      { property: 'border-top-color', value: (t) => t.color.border },
      { property: 'border-top-left-radius', value: (t) => t.radius.lg },
      { property: 'padding-left', value: (t) => times(t.spacing, 6) },
    ],
  },
  {
    components: ['DialogContent'],
    selector: '[data-slot="dialog-overlay"]',
    expect: [{ property: 'background-color', value: (t) => faded(t.color.background, 80) }],
  },
  {
    components: ['DialogHeader', 'DialogTitle'],
    selector: '[data-slot="dialog-title"]',
    expect: [
      { property: 'font-size', value: (t) => t.text.lg.size },
      { property: 'font-weight', value: (t) => t.fontWeight.semibold },
    ],
  },
  {
    components: ['DialogDescription'],
    selector: '[data-slot="dialog-description"]',
    expect: [
      { property: 'color', value: (t) => t.color['muted-foreground'] },
      { property: 'font-size', value: (t) => t.text.sm.size },
    ],
  },
  {
    components: ['DialogFooter', 'DialogClose'],
    selector: '[data-slot="dialog-footer"] [data-variant="outline"]',
    expect: [
      { property: 'height', value: (t) => times(t.spacing, 9) },
      { property: 'border-top-left-radius', value: (t) => t.radius.md },
    ],
  },
];

export function OpenForm(): ReactNode {
  return (
    <main className="bg-background p-6 font-sans text-foreground">
      <h1>Members</h1>
      <Dialog defaultOpen>
        <DialogTrigger asChild>
          <Button>Invite member</Button>
        </DialogTrigger>
        <DialogContent closeLabel="Close">
          <DialogHeader>
            <DialogTitle>Invite a member</DialogTitle>
            <DialogDescription>They get a link by email.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1">
            <Label htmlFor="address">Email address</Label>
            <Input id="address" type="email" />
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button>Send</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </main>
  );
}

const root = typeof document === 'undefined' ? null : document.getElementById('root');
if (root !== null) createRoot(root).render(<OpenForm />);
