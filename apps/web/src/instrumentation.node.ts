// Traces of the web app (docs/adr/0017): Next.js's own spans, redacted, over OTLP, and `traceparent`
// on the backend-for-frontend's calls to the services. Configured by the OTEL_* variables that
// `pnpm web:dev|web:start|web:e2e` set; OTEL_SDK_DISABLED=true turns it off.
import { startWebTelemetry } from '@workspace/telemetry/web';

startWebTelemetry();
