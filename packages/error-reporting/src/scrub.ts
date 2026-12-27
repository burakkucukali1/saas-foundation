import type { ErrorEvent, Exception, StackFrame } from '@sentry/core';
import { redactString } from '@workspace/logger/redact';

// Every event passes here before it leaves the process (beforeSend, docs/adr/0027). It is rebuilt
// from an allowlist, not cleaned of what is known to be bad: what an SDK version adds later (request
// data, cookies, headers, bodies, user, breadcrumbs, local variables, source lines, extra data,
// contexts) never reaches Sentry. Texts are redacted with the logger's rules.

/** The only tags an event may carry: which service, and which tenant and request it was about. */
export const ALLOWED_TAGS = ['service', 'tenant_id', 'request_id'] as const;
export type AllowedTag = (typeof ALLOWED_TAGS)[number];

/** Tag values are identifiers: short, printable, no spaces (as request ids are, @workspace/http). */
const TAG_VALUE = /^[A-Za-z0-9._:-]{1,128}$/;

function redactText(value: string | undefined): string | undefined {
  return value === undefined ? undefined : redactString(value);
}

/**
 * Error texts also lose the input values PostgreSQL puts in them: double-quoted
 * (`invalid input syntax for type uuid: "…"`) and in the brackets after a key
 * (`Key (name)=(…) already exists`). They are data, which the logger's rules do not know: names,
 * addresses, free text. The logs keep them; Sentry is outside the system, so it gets the shape of
 * the message only.
 */
export function redactErrorText(value: string | undefined): string | undefined {
  return (
    redactText(value)
      ?.replace(/"[^"]*"/g, '"[REDACTED]"')
      // Greedy to the line's last bracket: a value may itself contain one.
      .replace(/\)=\([^\n]*\)/g, ')=([REDACTED])')
  );
}

/**
 * A frame's file: for a browser frame of an inline script, the page's address. Its query and
 * fragment can carry anything (Keycloak's `state` and `session_state`, a product's parameters), so
 * only the origin and path are kept; they are enough to find the code.
 */
function scrubFilename(filename: string | undefined): string | undefined {
  if (filename === undefined || !/^https?:\/\//i.test(filename)) return redactText(filename);
  try {
    const url = new URL(filename);
    return redactText(`${url.origin}${url.pathname}`);
  } catch {
    return redactText(filename.replace(/[?#].*$/, ''));
  }
}

/** Drops the undefined entries, so the result has only fields that were present. */
function definedOnly<T extends object>(value: { [K in keyof T]?: T[K] | undefined }): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}

function scrubFrame(frame: StackFrame): StackFrame {
  return definedOnly<StackFrame>({
    filename: scrubFilename(frame.filename),
    function: redactText(frame.function),
    module: redactText(frame.module),
    lineno: frame.lineno,
    colno: frame.colno,
    in_app: frame.in_app,
  });
}

function scrubException(exception: Exception): Exception {
  const frames = exception.stacktrace?.frames;
  return definedOnly<Exception>({
    type: redactText(exception.type),
    value: redactErrorText(exception.value),
    mechanism:
      exception.mechanism === undefined
        ? undefined
        : {
            type: exception.mechanism.type,
            ...(exception.mechanism.handled === undefined
              ? {}
              : { handled: exception.mechanism.handled }),
          },
    stacktrace: frames === undefined ? undefined : { frames: frames.map(scrubFrame) },
  });
}

function scrubTags(tags: ErrorEvent['tags']): Partial<Record<AllowedTag, string>> {
  const result: Partial<Record<AllowedTag, string>> = {};
  for (const name of ALLOWED_TAGS) {
    const value = tags?.[name];
    if (typeof value === 'string' && TAG_VALUE.test(value)) result[name] = value;
  }
  return result;
}

/** A copy of the event with only the allowed fields, texts redacted; the input is not changed. */
export function scrubEvent(event: ErrorEvent): ErrorEvent {
  const values = event.exception?.values;
  return definedOnly<ErrorEvent>({
    type: undefined,
    event_id: event.event_id,
    timestamp: event.timestamp,
    level: event.level,
    platform: event.platform,
    environment: event.environment,
    release: event.release,
    // Kept as the SDK sets it: the browser SDK's `sdk.settings.infer_ip = 'never'` (set because
    // dataCollection.userInfo is off) is what stops Sentry storing the sender's IP address.
    sdk: event.sdk,
    message: redactErrorText(event.message),
    exception: values === undefined ? undefined : { values: values.map(scrubException) },
    tags: scrubTags(event.tags),
  });
}
