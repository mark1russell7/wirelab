/**
 * The start of the telemetry of the rig, for the command line and for vitest. It registers the one context of
 * `@mark1russell7/otel-ts`. The spans, the metrics and the log records leave the process only when the variable
 * `OTEL_EXPORTER_OTLP_ENDPOINT` has a value. With no endpoint, each span has a trace id and goes nowhere.
 */
import { startNodeContext, type NodeContext } from "@mark1russell7/otel-ts/node/context";

/** The service name of the rig in the telemetry. The variable `OTEL_SERVICE_NAME` replaces it. */
export const SERVICE_NAME = "wirelab-rig";

/** This function tells if the environment `env` has an endpoint for the telemetry. */
export const exportsTelemetry = (env: NodeJS.ProcessEnv): boolean => (env["OTEL_EXPORTER_OTLP_ENDPOINT"] ?? "") !== "";

/**
 * This function starts the telemetry. The caller calls `shutdown()` at its end, because that sends the last records.
 * The exporters load only when the environment has an endpoint.
 */
export async function startTelemetry(env: NodeJS.ProcessEnv = process.env): Promise<NodeContext> {
  const serviceName = env["OTEL_SERVICE_NAME"] ?? SERVICE_NAME;
  if (!exportsTelemetry(env)) return startNodeContext({ serviceName, env });
  const exporting = await import("@mark1russell7/otel-ts/node/export");
  await exporting.preloadOtlpExporters(env);
  const meterProvider = exporting.exportMeterProvider({ env });
  const loggerProvider = exporting.exportLoggerProvider({ env });
  return startNodeContext({
    serviceName,
    env,
    spanProcessors: exporting.exportSpanProcessors({ env }),
    ...(meterProvider === undefined ? {} : { meterProvider }),
    ...(loggerProvider === undefined ? {} : { loggerProvider }),
  });
}
