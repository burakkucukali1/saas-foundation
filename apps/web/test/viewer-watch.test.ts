import { beforeEach, describe, expect, it, vi } from 'vitest';

// When a tab loads again because of another user (docs/adr/0064), with React's two hooks and the
// browser stood in for. Two real tabs are in e2e/shell.spec.ts.

const react = vi.hoisted(() => ({
  ref: undefined as { current: unknown } | undefined,
  cleanup: undefined as (() => void) | undefined,
}));
vi.mock('react', () => ({
  useRef: (first: unknown) => (react.ref ??= { current: first }),
  useEffect: (effect: () => (() => void) | undefined) => {
    react.cleanup?.();
    react.cleanup = effect();
  },
}));
const { ViewerWatch } = await import('../src/app/_shell/viewer-watch.tsx');

const reload = vi.fn();
const posted: unknown[] = [];
let open: { onmessage: ((event: { data: unknown }) => void) | undefined }[] = [];
let listeners: ((event: { persisted: boolean }) => void)[] = [];

beforeEach(() => {
  Object.assign(react, { ref: undefined, cleanup: undefined });
  reload.mockClear();
  posted.length = 0;
  open = [];
  listeners = [];
  vi.stubGlobal(
    'BroadcastChannel',
    class {
      onmessage: ((event: { data: unknown }) => void) | undefined;
      constructor() {
        open.push(this);
      }
      postMessage(data: unknown): void {
        posted.push(data);
      }
      close(): void {
        open = open.filter((each) => each !== this);
      }
    },
  );
  vi.stubGlobal('window', {
    location: { reload },
    addEventListener: (_: string, listener: (typeof listeners)[number]) => listeners.push(listener),
    removeEventListener: (_: string, listener: (typeof listeners)[number]) => {
      listeners = listeners.filter((each) => each !== listener);
    },
  });
});

describe('a tab', () => {
  it('says whose it is, and loads again only when it hears of someone else', () => {
    ViewerWatch({ viewer: 'user-a' });
    expect(posted).toEqual(['user-a']);
    open[0]?.onmessage?.({ data: 'user-a' });
    expect(reload).not.toHaveBeenCalled();
    open[0]?.onmessage?.({ data: 'user-b' });
    expect(reload).toHaveBeenCalledOnce();
  });

  it('loads again when its own refresh brings another user', () => {
    ViewerWatch({ viewer: 'user-a' });
    ViewerWatch({ viewer: 'user-a' });
    expect(reload).not.toHaveBeenCalled();
    ViewerWatch({ viewer: 'user-b' });
    expect(reload).toHaveBeenCalledOnce();
  });

  it('loads again when the browser kept it for the back button, and not when it is new', () => {
    ViewerWatch({ viewer: 'user-a' });
    for (const listener of listeners) listener({ persisted: false });
    expect(reload).not.toHaveBeenCalled();
    for (const listener of listeners) listener({ persisted: true });
    expect(reload).toHaveBeenCalledOnce();
  });

  it('leaves nothing behind', () => {
    ViewerWatch({ viewer: 'user-a' });
    react.cleanup?.();
    expect(open).toEqual([]);
    expect(listeners).toEqual([]);
  });
});
