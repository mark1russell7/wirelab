/**
 * The capture of the telemetry of the checks, for the tests. `captureTelemetry` of `rigor-testkit` keeps the spans, the
 * log records and the metrics in memory. It sets no context manager, so this module starts the one context of
 * `@mark1russell7/otel-ts`. Without a context manager, no span is active, and an error record has no trace.
 */
import { startNodeContext } from "@mark1russell7/otel-ts/node/context";
import { captureTelemetry, type OwnSdkTelemetryCapture } from "@mark1russell7/rigor-testkit/otel";
import { logs, metrics, trace } from "@opentelemetry/api";
import { CHECK_ATTRIBUTES, CHECK_SIGNALS } from "./check-telemetry.ts";
import { exportsTelemetry, SERVICE_NAME } from "./telemetry.ts";

/** The capture of one test. */
export interface CheckCapture {
  readonly telemetry: OwnSdkTelemetryCapture;
  /** This function gives the count of the problems of each check and kind, after the last collection. */
  readonly problemCounts: () => Promise<Record<string, number>>;
  /** This function removes the providers of the capture, and the context that the capture started. */
  readonly end: () => Promise<void>;
}

/**
 * This function starts a capture. A run of vitest with an endpoint has its context already, and otel-ts refuses a second
 * one. The capture then keeps that context, and only replaces the providers.
 */
export function captureChecks(): CheckCapture {
  const own = exportsTelemetry(process.env) ? undefined : startNodeContext({ serviceName: SERVICE_NAME });
  for (const api of [trace, metrics, logs]) api.disable();
  const telemetry = captureTelemetry();
  const unregister = telemetry.register();
  return {
    telemetry,
    problemCounts: async () => {
      const { resourceMetrics } = await telemetry.metricReader.collect();
      const metric = resourceMetrics.scopeMetrics.flatMap((scope) => scope.metrics).filter((one) => one.descriptor.name === CHECK_SIGNALS.problems);
      const points = metric.flatMap((one) => one.dataPoints as readonly { readonly attributes: Readonly<Record<string, unknown>>; readonly value: unknown }[]);
      return Object.fromEntries(points.map((point) => [`${String(point.attributes[CHECK_ATTRIBUTES.name])} ${String(point.attributes[CHECK_ATTRIBUTES.problemKind])}`, Number(point.value)]));
    },
    end: async () => {
      unregister();
      await telemetry.shutdown();
      await own?.shutdown();
    },
  };
}
