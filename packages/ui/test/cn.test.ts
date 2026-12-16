import { describe, expect, it } from 'vitest';
import { cn } from '../src/cn.ts';

describe('cn', () => {
  it('joins class names and skips empty ones', () => {
    expect(cn('a', false, undefined, null, '', 'b')).toBe('a b');
  });
});
