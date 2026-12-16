import type { Span, SpanProcessor } from '@opentelemetry/sdk-trace';
// The pino-free entry point: importing pino here would load it before the instrumentation exists.
import { isSensitiveKey, REDACTED, redactString } from '@workspace/logger/redact';

/**
 * Client addresses and user agents are personal data; they are never exported. Older semantic
 * convention names are listed too, in case an instrumentation still emits them.
 */
const PERSONAL_ATTRIBUTES = new Set([
  'client.address',
  'network.peer.address',
  'user_agent.original',
  'http.client_ip',
  'net.peer.ip',
  'net.sock.peer.addr',
  'http.user_agent',
]);

/** Query strings often carry tokens or codes; they are never exported. */
const QUERY_ATTRIBUTE = 'url.query';
/**
 * Raw paths can carry tokens in path parameters (`/reset/<code>`); only the route template is
 * exported, as in the request log of @workspace/http.
 */
const PATH_ATTRIBUTES = new Set(['url.path', 'http.target']);
const FULL_URL_ATTRIBUTES = new Set(['url.full', 'http.url']);
/** Next.js repeats the span name in an attribute. */
const NAME_ATTRIBUTES = new Set(['next.span_name']);
const ROUTE_ATTRIBUTE = 'http.route';
const URL_IN_TEXT = /\b[a-z][a-z0-9+.-]*:\/\/\S*/gi;
const QUERY_IN_TEXT = /\?[^\s#]*/g;

function routeOf(span: Span): string | undefined {
  const route = span.attributes[ROUTE_ATTRIBUTE];
  return typeof route === 'string' ? route : undefined;
}

/** `scheme://host[:port]` followed by the route template, or by REDACTED when there is none. */
function redactFullUrl(value: string, route: string | undefined): string {
  const origin = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i.exec(value)?.[0];
  if (origin === undefined) return REDACTED;
  return `${redactString(origin)}${route ?? `/${REDACTED}`}`;
}

/**
 * A span name keeps no URL and no query string: Next.js names its fetch spans
 * `fetch <METHOD> <url>`, and such a name holds ids and tokens. A URL keeps its origin, followed by
 * the route template when there is one. Span names also become a metric label (Tempo's span
 * metrics), so a name that held ids would make one series per id.
 */
export function redactSpanName(name: string, route?: string): string {
  const withoutUrls = name.replace(URL_IN_TEXT, (url) => redactFullUrl(url, route));
  return redactString(withoutUrls.replace(QUERY_IN_TEXT, ''));
}

export function redactAttribute(key: string, value: unknown, route?: string): unknown {
  if (PERSONAL_ATTRIBUTES.has(key) || key === QUERY_ATTRIBUTE) return REDACTED;
  // Header attributes (http.request.header.cookie, ...) and custom ones: judge by the last segment.
  if (isSensitiveKey(key.split('.').at(-1) ?? key)) return REDACTED;
  if (PATH_ATTRIBUTES.has(key)) return route ?? REDACTED;
  if (typeof value === 'string') {
    if (FULL_URL_ATTRIBUTES.has(key)) return redactFullUrl(value, route);
    if (NAME_ATTRIBUTES.has(key)) return redactSpanName(value, route);
    return redactString(value);
  }
  if (Array.isArray(value)) return value.map((item: unknown) => redactAttribute(key, item, route));
  return value;
}

/**
 * Redacts a span before it is exported: its name (see redactSpanName), attributes, status message and
 * event attributes (for example `exception.message` and `exception.stacktrace`) get the logger's
 * redaction rules.
 */
export function redactSpan(span: Span): void {
  const route = routeOf(span);
  const name = redactSpanName(span.name, route);
  if (name !== span.name) span.updateName(name);
  for (const [key, value] of Object.entries(span.attributes)) {
    if (value === undefined) continue;
    const redacted = redactAttribute(key, value, route);
    if (redacted !== value) span.setAttribute(key, redacted);
  }
  // Instrumentations copy error messages into the status (only ERROR statuses carry a message).
  const { code, message } = span.status;
  if (message !== undefined) span.setStatus({ code, message: redactString(message) });
  for (const event of span.events) {
    const attributes = event.attributes;
    if (attributes === undefined) continue;
    for (const [key, value] of Object.entries(attributes)) {
      if (value !== undefined) attributes[key] = redactAttribute(key, value, route);
    }
  }
}

/**
 * Span processor that redacts in `onEnding`, the last moment a span can still be changed. It must
 * come before the exporting processor. `onEnding` is marked experimental in the SDK; the version
 * is pinned and the telemetry tests prove the redaction, in a unit test and end to end.
 */
export const redactingSpanProcessor: SpanProcessor = {
  onStart: () => undefined,
  onEnding: redactSpan,
  onEnd: () => undefined,
  forceFlush: () => Promise.resolve(),
  shutdown: () => Promise.resolve(),
};
