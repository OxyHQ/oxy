import { AwsInstrumentation } from '@opentelemetry/instrumentation-aws-sdk';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PinoInstrumentation } from '@opentelemetry/instrumentation-pino';
import { SocketIoInstrumentation } from '@opentelemetry/instrumentation-socket.io';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { shouldSuppressHttpTrace } from './utils/telemetryRedaction.js';
import { isInsideTracedFetch } from './utils/tracedFetch.js';

// The one per-service setting is where the collector sidecar listens
// (OTEL_EXPORTER_OTLP_ENDPOINT); a service without a sidecar leaves it unset and
// tracing stays off. Everything else is fixed here: traces only, 1% sampling
// (an unsampled X-Ray bill at ~45M requests a month is ~$230), the production
// resource attributes. The SDK reads these names when it is constructed; a
// value a caller already set (the image smoke test samples everything) wins.
process.env.OTEL_TRACES_SAMPLER ??= 'parentbased_traceidratio';
process.env.OTEL_TRACES_SAMPLER_ARG ??= '0.01';
process.env.OTEL_EXPORTER_OTLP_PROTOCOL ??= 'http/protobuf';
process.env.OTEL_RESOURCE_ATTRIBUTES ??= `deployment.environment.name=${process.env.NODE_ENV ?? 'development'},service.namespace=oxy`;

const enabled =
  process.env.OTEL_SDK_DISABLED !== 'true' && Boolean(process.env.OTEL_EXPORTER_OTLP_ENDPOINT);

const sdk = enabled
  ? new NodeSDK({
      serviceName: process.env.OTEL_SERVICE_NAME ?? 'oxy-api',
      // Traces only, sampled as set above.
      // Metrics are Oxy ecosystem telemetry's job, not CloudWatch's.
      traceExporter: new OTLPTraceExporter(),
      // Only the libraries this API runs on. Redis stays uninstrumented: session
      // cache values contain bearer and refresh tokens, and Redis spans must never
      // copy command arguments into the telemetry trust boundary.
      instrumentations: [
        new HttpInstrumentation({
          // HTTP instrumentation records the raw target before Express can
          // replace parameters with its route template. Do not create spans
          // when that target can contain credentials.
          ignoreIncomingRequestHook: (request) => shouldSuppressHttpTrace(request.url),
        }),
        new ExpressInstrumentation(),
        // Every API `fetch` goes through `tracedFetch`, which records its own
        // client span on Node AND Bun (Bun's fetch never reaches undici). Skip
        // those requests here so Node does not record and propagate them twice;
        // `fetch` from third-party code is still traced by undici on Node.
        new UndiciInstrumentation({ ignoreRequestHook: () => isInsideTracedFetch() }),
        new SocketIoInstrumentation(),
        new AwsInstrumentation(),
        new PinoInstrumentation(),
      ],
    })
  : null;

sdk?.start();

/** Flush telemetry during the server's existing graceful-shutdown window. */
export const shutdownTelemetry = async (): Promise<void> => {
  await sdk?.shutdown();
};
