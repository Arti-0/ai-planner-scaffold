/**
 * Explicit OpenTelemetry wiring for LLM routes — two deliberate choices:
 *
 * 1. EXPLICIT provider, not global registration. `provider.register()` mutates
 *    process-wide state, and whether it sticks depends on import order and on
 *    which runtime (dev server, test runner, serverless worker) got there
 *    first. An explicit NodeTracerProvider owned by this module has no
 *    ordering problem: whoever wants the tracer asks for it.
 *
 * 2. FLUSH before serverless death. Span processors batch; a serverless
 *    function is frozen or killed the moment the response ends. Call
 *    `telemetry.flush()` (best-effort, never throws) at the end of every
 *    request, or the spans die with the sandbox.
 *
 * Bring any SpanProcessor: a console/OTLP exporter, a vendor processor that
 * turns gen_ai.* spans into analytics events, or an in-memory one in tests.
 */
import {
  NodeTracerProvider,
  type SpanProcessor,
} from "@opentelemetry/sdk-trace-node";
import { resourceFromAttributes } from "@opentelemetry/resources";

export interface TelemetryOptions {
  serviceName: string;
  /** Processors receive every span; batching processors need flush(). */
  spanProcessors: SpanProcessor[];
  /** Tracer instrumentation scope name (defaults to the service name). */
  tracerName?: string;
  warn?: (message: string) => void;
}

export interface Telemetry {
  tracer: ReturnType<NodeTracerProvider["getTracer"]>;
  /** Drain batched spans. Best-effort: resolves even if a processor fails. */
  flush(): Promise<void>;
  /** Flush + release resources (long-lived processes, test teardown). */
  shutdown(): Promise<void>;
}

/**
 * Create an isolated telemetry handle. Nothing global is registered; pass
 * `telemetry.tracer` to whatever needs to emit spans and call
 * `telemetry.flush()` before the runtime can die.
 */
export function createTelemetry(options: TelemetryOptions): Telemetry {
  const warn = options.warn ?? console.warn;
  const provider = new NodeTracerProvider({
    resource: resourceFromAttributes({ "service.name": options.serviceName }),
    spanProcessors: options.spanProcessors,
  });
  return {
    tracer: provider.getTracer(options.tracerName ?? options.serviceName),
    flush: async () => {
      try {
        await provider.forceFlush();
      } catch (err) {
        warn(`[telemetry] flush failed (best-effort): ${String(err)}`);
      }
    },
    shutdown: async () => {
      try {
        await provider.shutdown();
      } catch (err) {
        warn(`[telemetry] shutdown failed (best-effort): ${String(err)}`);
      }
    },
  };
}
