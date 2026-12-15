import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { findLooseObjects } from '../src/strictness.ts';

describe('findLooseObjects', () => {
  it('accepts schemas that are strict all the way down', () => {
    const schema = z.strictObject({
      name: z.string(),
      tags: z.array(z.strictObject({ key: z.string() })),
      owner: z.strictObject({ id: z.uuid() }).optional().nullable(),
      kind: z.union([z.strictObject({ a: z.string() }), z.literal('none')]),
      meta: z.record(z.string(), z.strictObject({ v: z.number() })),
      pair: z.tuple([z.strictObject({ x: z.number() }), z.string()]),
      count: z.string().pipe(z.coerce.number()),
    });
    expect(findLooseObjects(schema)).toEqual([]);
  });

  it.each([
    ['top level', z.object({ a: z.string() }), ['(root)']],
    ['loose object', z.looseObject({ a: z.string() }), ['(root)']],
    ['nested', z.strictObject({ s: z.object({ a: z.string() }) }), ['(root).s']],
    ['in an array', z.strictObject({ s: z.array(z.object({})) }), ['(root).s[]']],
    ['behind optional', z.strictObject({ s: z.object({}).optional() }), ['(root).s']],
    ['in a union', z.strictObject({ s: z.union([z.object({}), z.string()]) }), ['(root).s']],
    ['in a record', z.strictObject({ s: z.record(z.string(), z.object({})) }), ['(root).s{}']],
    ['in a tuple', z.strictObject({ s: z.tuple([z.string(), z.object({})]) }), ['(root).s[1]']],
    ['with a default', z.strictObject({ s: z.object({}).default({}) }), ['(root).s']],
  ])('finds a loose object %s', (_where, schema, expected) => {
    expect(findLooseObjects(schema)).toEqual(expected);
  });
});
