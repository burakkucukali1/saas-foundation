import {
  pino,
  stdTimeFunctions,
  type Bindings,
  type ChildLoggerOptions,
  type DestinationStream,
  type Logger,
} from 'pino';
import { format } from 'node:util';
import { redactObject, redactString, redactUnknown } from './redact.ts';

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface CreateLoggerOptions {
  /** Service or component name, written as `service` on every line. */
  readonly name: string;
  readonly level?: LogLevel;
  /** Where lines go; standard output by default. Tests pass their own stream. */
  readonly destination?: DestinationStream;
}

interface LogCall {
  readonly object?: Record<string, unknown>;
  readonly template?: string;
  readonly parameters: readonly unknown[];
}

/** Splits pino's call forms: (msg, ...params), (object, msg?, ...params), (error, msg?, ...params). */
function splitLogCall(args: readonly unknown[]): LogCall | undefined {
  const [first, ...rest] = args;
  const template = typeof rest[0] === 'string' ? rest[0] : undefined;
  if (first instanceof Error) {
    // pino uses the error's message when no message is given.
    return template === undefined
      ? { object: { err: first }, template: first.message, parameters: [] }
      : { object: { err: first }, template, parameters: rest.slice(1) };
  }
  if (typeof first === 'object' && first !== null) {
    const object = first as Record<string, unknown>;
    return template === undefined
      ? { object, parameters: [] }
      : { object, template, parameters: rest.slice(1) };
  }
  if (typeof first === 'string') return { template: first, parameters: rest };
  return undefined;
}

/**
 * Turns the arguments of a log call into a redacted form: the merge object is redacted, and the
 * message is formatted here (printf-style, from already redacted parameters) and then redacted as
 * a whole, so a secret split across template and parameters (`'Bearer %s', token`) is caught.
 */
export function redactLogArguments(args: readonly unknown[]): unknown[] {
  const call = splitLogCall(args);
  if (call === undefined) return args.map(redactUnknown);
  const result: unknown[] = [];
  if (call.object !== undefined) result.push(redactObject(call.object));
  if (call.template !== undefined) {
    result.push(redactString(format(call.template, ...call.parameters.map(redactUnknown))));
  }
  return result;
}

/**
 * pino resets the bindings formatter for child loggers unless it is passed again, so child bindings
 * would skip redaction. pino creates a child with `Object.create(parent)`, so the `child` installed on
 * the root logger is inherited by every descendant and always passes the redacting formatter.
 */
function redactChildBindings(logger: Logger): Logger {
  // Read unbound on purpose: it is always called with the right `this` below.
  const pinoChild: unknown = Reflect.get(logger, 'child');
  function child(this: Logger, bindings: Bindings, options?: ChildLoggerOptions): Logger {
    const redactingOptions: ChildLoggerOptions = {
      ...options,
      formatters: { ...options?.formatters, bindings: (values) => redactObject(values) },
    };
    return Reflect.apply(pinoChild as typeof child, this, [bindings, redactingOptions]);
  }
  Object.defineProperty(logger, 'child', { value: child, writable: true, configurable: true });
  return logger;
}

/**
 * JSON logger for services. Secrets and personal data are redacted in objects, child bindings and
 * messages (see redact.ts); never rely on callers to remember.
 */
export function createLogger(options: CreateLoggerOptions): Logger {
  const logger = pino(
    {
      level: options.level ?? 'info',
      base: { service: options.name },
      timestamp: stdTimeFunctions.isoTime,
      // Errors are already serialized safely by redaction; pino's own serializer would add properties back.
      serializers: { err: (value: unknown) => value },
      formatters: {
        level: (label) => ({ level: label }),
        bindings: (bindings) => redactObject(bindings),
        log: (object) => redactObject(object),
      },
      hooks: {
        logMethod(args, method) {
          // pino's overloads cannot be expressed for a generic argument list; the shape is preserved.
          Reflect.apply(method, this, redactLogArguments(args));
        },
      },
    },
    options.destination,
  );
  return redactChildBindings(logger);
}
