/**
 * The capture of the telemetry of the checks, for the tests. `captureTelemetry` of `rigor-testkit` keeps the spans, the
 * log records and the metrics in memory. It sets no context manager, so this module adds one. Without a context
 * manager, no span is active, and an error record has no trace.
 */
import { captureTelemetry, type OwnSdkTelemetryCapture } from "@mark1russell7/rigor-testkit/otel";
import { context, logs, metrics, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { CHECK_ATTRIBUTES, CHECK_SIGNALS } from "./check-telemetry.ts";

/** The capture of one test. */
export interface CheckCapture {
  readonly telemetry: OwnSdkTelemetryCapture;
  /** This function gives the count of the problems of each check and kind, after the last collection. */
  readonly problemCounts: () => Promise<Record<string, number>>;
  /** This function removes the providers and the context manager. */
  readonly end: () => Promise<void>;
}

/** This function starts a capture. It removes each provider that a run of vitest with an endpoint set before it. */
export function captureChecks(): CheckCapture {
  for (const api of [trace, metrics, logs, context]) api.disable();
  const telemetry = captureTelemetry();
  const unregister = telemetry.register();
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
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
      context.disable();
      await telemetry.shutdown();
    },
  };
}
