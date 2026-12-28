/**
 * The telemetry of a test run. The option `experimental.openTelemetry` of `vitest.config.ts` loads this file in each
 * process of vitest when the environment has an endpoint. Vitest calls `shutdown()` at the end of the process. Thus the
 * gates that a probe test starts export their spans, metrics and log records.
 */
import type { NodeContext } from "@mark1russell7/otel-ts/node/context";
import { startTelemetry } from "./telemetry.ts";

const telemetry: NodeContext = await startTelemetry();

export default telemetry;
