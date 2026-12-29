import { describe, expect, it } from 'vitest';
import { cn } from '../src/lib/utils.ts';

describe('cn', () => {
  it('joins class names and skips empty ones', () => {
    expect(cn('a', false, undefined, null, '', 'b')).toBe('a b');
  });

  it('lets a later class win over an earlier one of the same kind', () => {
    expect(cn('px-4 py-2 bg-primary', 'px-6 bg-secondary')).toBe('py-2 px-6 bg-secondary');
  });

  it('keeps the theme’s own text sizes and colours apart', () => {
    // `text-sm` is a size and `text-muted-foreground` a colour: both stay.
    expect(cn('text-sm', 'text-muted-foreground')).toBe('text-sm text-muted-foreground');
  });
});
