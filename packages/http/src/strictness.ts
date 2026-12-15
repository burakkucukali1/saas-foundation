import type { z } from 'zod';

function isStrict(object: z.core.$ZodObject): boolean {
  return object._zod.def.catchall?._zod.def.type === 'never';
}

/**
 * Paths of object schemas that accept unknown fields (`z.object`, `z.looseObject`), anywhere in the
 * schema. Request schemas must be strict all the way down (`z.strictObject`), so that the declared
 * contract and the runtime behaviour agree. Lazy (recursive) schemas are not followed.
 */
export function findLooseObjects(schema: z.core.$ZodType, path = '(root)'): string[] {
  // Every Zod schema is one of the core types; the union gives typed access to its definition.
  const typed = schema as z.core.$ZodTypes;
  const def = typed._zod.def;
  switch (def.type) {
    case 'object': {
      const own = isStrict(typed as z.core.$ZodObject) ? [] : [path];
      const nested = Object.entries(def.shape).flatMap(([key, value]) =>
        findLooseObjects(value, `${path}.${key}`),
      );
      return [...own, ...nested];
    }
    case 'array':
      return findLooseObjects(def.element, `${path}[]`);
    case 'optional':
    case 'nullable':
    case 'default':
    case 'prefault':
    case 'nonoptional':
    case 'readonly':
    case 'catch':
      return findLooseObjects(def.innerType, path);
    case 'pipe':
      return findLooseObjects(def.in, path);
    case 'union':
      return def.options.flatMap((option) => findLooseObjects(option, path));
    case 'intersection':
      return [...findLooseObjects(def.left, path), ...findLooseObjects(def.right, path)];
    case 'record':
      return findLooseObjects(def.valueType, `${path}{}`);
    case 'tuple':
      return def.items.flatMap((item, index) =>
        findLooseObjects(item, `${path}[${String(index)}]`),
      );
    default:
      return [];
  }
}

const checked = new WeakSet<object>();

/** Throws (a programming error, answered with 500) unless the schema is strict all the way down. */
export function assertStrictSchema(schema: z.core.$ZodType): void {
  if (checked.has(schema)) return;
  const loose = findLooseObjects(schema);
  if (loose.length > 0) {
    throw new Error(
      `Request schemas must use z.strictObject; these objects accept unknown fields: ${loose.join(', ')}`,
    );
  }
  checked.add(schema);
}
