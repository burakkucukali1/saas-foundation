// Redaction of secrets and personal data before anything is written to a log.
// Applied to every logged object, child binding and message string (see logger.ts).

export const REDACTED = '[REDACTED]';
const MAX_DEPTH = 10;

/**
 * Keys whose values are never logged, at any depth. Matched against the key in snake case
 * (`dbPass` -> `db_pass`), so camelCase keys are caught too.
 */
const SENSITIVE_KEY = new RegExp(
  [
    '(^|[-_])(pass|pwd|auth|jwt|otp|dsn|ssn|iban|ip)($|[-_])',
    'passw(or)?d',
    'passphrase',
    'secret',
    'token',
    'authorization',
    'cookie',
    'api[-_]?key',
    'credential',
    'private[-_]?key',
    'session',
    'conn(ection)?[-_]?str(ing)?',
    'card[-_]?number',
    'ip[-_]?addr(ess)?',
    'e-?mail',
    'phone',
  ].join('|'),
  'i',
);

/** Secret parameter names; a prefix is allowed (DB_PASSWORD, PGPASSWORD, csrf_token, x-api-key). */
const SECRET_PARAMETER = 'passw(?:or)?d|pwd|passphrase|token|secret|api[-_]?key|credential';

const STRING_PATTERNS: readonly (readonly [RegExp, string])[] = [
  // Credentials in connection strings: scheme://user:password@host (user may be empty)
  // (greedy up to the last @, so an unencoded @ in the password does not leak its tail)
  // Starts only at the beginning of a scheme and every part is bounded, so long inputs stay linear.
  [/((?<![a-z0-9+.-])[a-z][a-z0-9+.-]{0,31}:\/\/[^:/\s@]{0,256}:)\S{1,512}@/gi, `$1${REDACTED}@`],
  // Secrets as key=value, key: value or "key":"value", in query strings, connection strings, env
  // dumps and JSON text. Quoted values are replaced up to the closing quote. `code` (OAuth) only as
  // a whole name, so status_code stays readable.
  [
    new RegExp(
      `((?<![\\w-])(?:[\\w-]{0,32}(?:${SECRET_PARAMETER})|code)["']?\\s*[:=]\\s*)(?:"[^"]*"|'[^']*'|[^&\\s;,"']+)`,
      'gi',
    ),
    `$1${REDACTED}`,
  ],
  // Authorization header values
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, `$1 ${REDACTED}`],
  // JSON Web Tokens
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, REDACTED],
  // Email addresses
  [
    /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}/g,
    REDACTED,
  ],
];

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key.replace(/([a-z0-9])([A-Z])/g, '$1_$2'));
}

/**
 * Longer strings are cut before redaction. Error messages can repeat request input (PostgreSQL quotes
 * invalid values); the cut keeps redaction cheap and the log line bounded.
 */
export const MAX_STRING_LENGTH = 16_384;
const TRUNCATED = '…[truncated]';

export function redactString(value: string): string {
  let result =
    value.length > MAX_STRING_LENGTH ? `${value.slice(0, MAX_STRING_LENGTH)}${TRUNCATED}` : value;
  for (const [pattern, replacement] of STRING_PATTERNS)
    result = result.replace(pattern, replacement);
  return result;
}

/** Plain serialization of an error: type, message, stack, code and cause. Other properties are dropped. */
function serializeError(
  error: Error,
  seen: WeakSet<object>,
  depth: number,
): Record<string, unknown> {
  const result: Record<string, unknown> = {
    type: error.name,
    message: redactString(error.message),
  };
  if (error.stack !== undefined) result['stack'] = redactString(error.stack);
  const code: unknown = (error as { code?: unknown }).code;
  if (typeof code === 'string' || typeof code === 'number') result['code'] = code;
  if (error.cause !== undefined) result['cause'] = redactValue(error.cause, seen, depth + 1);
  return result;
}

function redactValue(value: unknown, seen: WeakSet<object>, depth: number): unknown {
  if (typeof value === 'string') return redactString(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth > MAX_DEPTH) return '[TRUNCATED]';
  if (seen.has(value)) return '[CIRCULAR]';
  seen.add(value);
  try {
    if (value instanceof Error) return serializeError(value, seen, depth);
    if (ArrayBuffer.isView(value)) return `[BINARY ${String(value.byteLength)} bytes]`;
    if (value instanceof Date) return value;
    if (Array.isArray(value)) return value.map((item) => redactValue(item, seen, depth + 1));
    const toJSON: unknown = (value as { toJSON?: unknown }).toJSON;
    if (typeof toJSON === 'function') {
      return redactValue((toJSON as () => unknown).call(value), seen, depth + 1);
    }
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      // Keys can carry data too (`{ 'alice@example.test': 3 }`).
      result[redactString(key)] = isSensitiveKey(key)
        ? REDACTED
        : redactValue(item, seen, depth + 1);
    }
    return result;
  } finally {
    seen.delete(value);
  }
}

/** Returns a redacted copy of any value (strings, objects, arrays, errors). */
export function redactUnknown(value: unknown): unknown {
  return redactValue(value, new WeakSet(), 0);
}

/** Returns a redacted copy of a log object; the input is not changed. */
export function redactObject(value: Record<string, unknown>): Record<string, unknown> {
  const result = redactValue(value, new WeakSet(), 0);
  return typeof result === 'object' && result !== null && !Array.isArray(result)
    ? (result as Record<string, unknown>)
    : { value: result };
}
